import { CommonModule } from '@angular/common';
import { Component, Injector, Input } from '@angular/core';
import { AbstractControl, FormBuilder, FormGroup, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { NgbActiveModal, NgbModalModule } from '@ng-bootstrap/ng-bootstrap';
import { Member, Member_settings } from '../../interfaces/member.interface';
import { FileService, S3_ROOT_FOLDERS } from '../../services/files.service';
import { of } from 'rxjs';
import { MembersService } from '../../services/members.service';
import { ImageService } from '../../services/image.service';
import { ToastService } from '../../services/toast.service';
import { MemberSettingsService } from '../../services/member-settings.service';
import { normalizeFrenchPhoneNumber } from '../../pipes/phone.pipe';
import { getFfbRankingCodeParts } from '../../utils/ffb-ranking.util';
import { SystemDataService } from '../../services/system-data.service';
import { NfcMemberSummaryComponent } from '../nfc-member-summary.component';
import { Router } from '@angular/router';
import { BACK_ROUTE_ABS_PATHS } from '../../../back/routes/back-route-paths';
import {
  NotificationSubscriptionService,
  NotificationTopic,
} from '../../../front/front/pages/home-page/notification-subscription/notification-subscription.service';


@Component({
  selector: 'app-get-member-settings',
  imports: [CommonModule, FormsModule, ReactiveFormsModule, NgbModalModule, NfcMemberSummaryComponent],

  templateUrl: './get-member-settings.html',
  styleUrls: ['./get-member-settings.scss']
})
export class GetMemberSettingsComponent {
  private readonly frenchPhonePattern = /^\s*(?:(?:(?:\+33|0033|33)[ .-]?[1-9])|0[1-9])(?:[ .-]?\d{2}){4}\s*$/;
  @Input() readonly member!: Member;
  preferenceForm !: FormGroup;
  preference!: Member_settings;
  base64_ico: string = '';
  full_name: string = '';
  avatarFileExists = false;
  // Sauvegarder les valeurs initiales pour la comparaison
  initialSettings!: Member_settings;
  private initialPushTopics: NotificationTopic[] = [];
  private notificationService?: NotificationSubscriptionService;
  webPushActive = false;
  saving = false;

  readonly default_ico = 'anybody.png';
  readonly avatar_path = S3_ROOT_FOLDERS.PORTRAITS + '/';

  constructor(
    private activeModal: NgbActiveModal,
    private formbuilder: FormBuilder,
    private fileService: FileService,
    private imageService: ImageService,
    private toastService: ToastService,
    private memberSettingsService: MemberSettingsService,
    private membersService: MembersService,
    private systemDataService: SystemDataService,
    private injector: Injector,
    private router: Router,

  ) {

    this.preferenceForm = this.formbuilder.group({
      ico_url$: [of(this.default_ico)],
      accept_mailing: [true],
      city: [''],
      email: [{ value: '', disabled: true }],
      phone_one: ['', (control: AbstractControl) =>
        control.value === this.initialSettings?.phone_one
          ? null
          : Validators.pattern(this.frenchPhonePattern)(control)],
      pushNews: [{ value: false, disabled: true }],
      pushPartner: [{ value: false, disabled: true }],
      pushAlerts: [{ value: false, disabled: true }],
    });
  }

  ngOnInit(): void {

    this.full_name = this.membersService.full_name(this.member);

    // Sauvegarder les valeurs initiales
    this.initialSettings = {
      accept_mailing: this.member.accept_mailing ?? true,
      city: this.member.city ?? '',
      email: this.member.email ?? '',
      phone_one: normalizeFrenchPhoneNumber(this.member.phone_one ?? ''),
    };

    this.preferenceForm.patchValue({
      accept_mailing: this.member.accept_mailing ?? true,
      city: this.member.city ?? '',
      email: this.member.email ?? '',
      phone_one: normalizeFrenchPhoneNumber(this.member.phone_one ?? ''),
    });
    this.systemDataService.get_configuration().subscribe((configuration) => {
      this.webPushActive = configuration.web_push_active ?? false;
      if (!this.webPushActive) {
        return;
      }

      const notificationService = this.getNotificationService();
      this.initialPushTopics = [...notificationService.preferences.topics];
      this.preferenceForm.patchValue({
        pushNews: this.initialPushTopics.includes('news'),
        pushPartner: this.initialPushTopics.includes('partner'),
        pushAlerts: this.initialPushTopics.includes('alerts'),
      });
      if (notificationService.isSupported) {
        this.preferenceForm.get('pushNews')?.enable();
        this.preferenceForm.get('pushPartner')?.enable();
        this.preferenceForm.get('pushAlerts')?.enable();
      }
    });

    this.memberSettingsService.getAvatarUrl(this.member).subscribe((avatarUrl) => {
      this.avatarFileExists = !!avatarUrl;
      this.preferenceForm.patchValue({
        ico_url$: of(avatarUrl)
      });
    });

  };

  get ico_url$() {
    return this.preferenceForm.get('ico_url$')?.value;
  }

  get ffbRankingParts() {
    const code = this.member.iv === undefined
      ? this.member.iv_code?.trim() || 'NC'
      : this.membersService.iv_code(this.member.iv);
    return getFfbRankingCodeParts(code);
  }

  normalizePhoneInput(): void {
    const phoneControl = this.preferenceForm.get('phone_one');
    const normalized = normalizeFrenchPhoneNumber(phoneControl?.value ?? '');
    phoneControl?.setValue(normalized);
  }

  async save(): Promise<void> {
    if (this.preferenceForm.invalid || this.saving) {
      this.preferenceForm.markAllAsTouched();
      return;
    }
    this.saving = true;
    const formValue = this.preferenceForm.getRawValue();
    if (this.webPushActive) {
      const pushTopics: NotificationTopic[] = [];
      if (formValue.pushNews) pushTopics.push('news');
      if (formValue.pushPartner) pushTopics.push('partner');
      if (formValue.pushAlerts) pushTopics.push('alerts');

      if (!this.samePushTopics(pushTopics, this.initialPushTopics)) {
        try {
          await this.getNotificationService().subscribe(pushTopics);
        } catch (error) {
          this.toastService.showError(
            'Notifications',
            error instanceof Error ? error.message : 'Impossible d’enregistrer les notifications.',
          );
          this.saving = false;
          return;
        }
      }
    }

    let new_preference: Member_settings = {
      accept_mailing: formValue.accept_mailing,
      city: formValue.city ?? '',
      email: formValue.email ?? '',
      phone_one: formValue.phone_one === this.initialSettings.phone_one
        ? this.member.phone_one ?? ''
        : normalizeFrenchPhoneNumber(formValue.phone_one ?? ''),
    };
    if (this.base64_ico) {
      await this.upload_avatar_file();
    }
    this.activeModal.close(new_preference);
  }

  private samePushTopics(first: NotificationTopic[], second: NotificationTopic[]): boolean {
    return first.length === second.length && first.every(topic => second.includes(topic));
  }

  private getNotificationService(): NotificationSubscriptionService {
    this.notificationService ??= this.injector.get(NotificationSubscriptionService);
    return this.notificationService;
  }

  exit() {
    this.activeModal.close(null);
  }

  async openNfc(): Promise<void> {
    if (this.saving) return;
    if ((this.preferenceForm.dirty || this.base64_ico)
      && !window.confirm('Quitter les paramètres sans enregistrer les modifications en cours ?')) return;
    try {
      if (await this.router.navigate([BACK_ROUTE_ABS_PATHS['Nfc']], { queryParams: { license: this.member.license_number } })) {
        this.activeModal.close(null);
      } else {
        this.toastService.showError('NFC', 'Navigation refusée.');
      }
    } catch (error) {
      console.error('[Navigation NFC]', error);
      this.toastService.showError('NFC', 'Impossible d’ouvrir l’espace NFC.');
    }
  }

  changeIco(event: Event) {
    const input = event.target as HTMLInputElement;
    if (input.files && input.files[0]) {
      const file = input.files[0];
      const reader = new FileReader();
      reader.onload = (e: any) => {
        const img = new Image();
        img.onload = () => {
          // Resize and convert to base64
          this.base64_ico = this.resize_to_avatar(img, 64);
          this.avatarFileExists = true;
          this.preferenceForm.patchValue({ ico_url$: of(this.base64_ico) });
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    }
  }

  resetIco() {
    this.base64_ico = '';
    this.avatarFileExists = false;
    this.delete_avatar_file();

  }

  private resize_to_avatar(img: HTMLImageElement, side: number): string {
    // 1. Crop to square
    const width = img.width;
    const height = img.height;
    let sx = 0, sy = 0, s = 0;
    if (width >= height) {
      // Paysage : crop centré
      s = height;
      sx = (width - height) / 2;
      sy = 0;
    } else {
      // Portrait : crop carré à partir de (height-width)/2
      s = width;
      sx = 0;
      sy = Math.max(0, (height - width) / 2);
    }

    // 2. Resize to side x side
    const canvas = document.createElement('canvas');
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

  // 3. Coller sur fond transparent
  ctx.clearRect(0, 0, side, side);

  // 4. Dessiner l'image recadrée et redimensionnée (carré)
  ctx.drawImage(img, sx, sy, s, s, 0, 0, side, side);

  // 5. Retourner en base64 PNG (transparence)
  return canvas.toDataURL('image/png', 0.95);
  }

  async delete_avatar_file() {
    const ico_file_name = this.full_name + '.png';
    await this.fileService.delete_file(this.avatar_path + ico_file_name).then(() => {
      this.memberSettingsService.set_settingsChange();
      this.toastService.showSuccess(` préférences de ${this.full_name}`, 'Photo supprimée');
    });
  }

  async upload_avatar_file() {
    const ico_blob = this.imageService.base64ToBlob(this.base64_ico);
    const ico_file = new File([ico_blob], `${this.full_name}.png`, { type: 'image/png' });
    await this.fileService.upload_file(ico_file, 'portraits/').then(() => {
      this.memberSettingsService.set_settingsChange();
      this.toastService.showSuccess(` préférences de ${this.full_name}`, 'Photo mise à jour');
    });
  }
}
