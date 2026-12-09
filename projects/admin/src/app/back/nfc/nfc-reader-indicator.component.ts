import { Component, Input } from '@angular/core';

export type NfcIndicatorState = 'connected' | 'checking' | 'refused' | 'paused' | 'disconnected';

@Component({
  selector: 'app-nfc-reader-indicator',
  standalone: true,
  template: `
    <span class="nfc-reader-icon" role="img"
      [class.state-connected]="state === 'connected'"
      [class.state-checking]="state === 'checking'"
      [class.state-refused]="state === 'refused'"
      [class.state-paused]="state === 'paused'"
      [class.state-disconnected]="state === 'disconnected'"
      [attr.title]="showTitle ? description : null" [attr.aria-label]="description">
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path d="M5 10c1.2 1.1 1.2 2.9 0 4M8 7c3.5 2.8 3.5 7.2 0 10M11 4c5.8 4.4 5.8 11.6 0 16"></path>
      </svg>
      <span class="nfc-reader-label" aria-hidden="true">NFC</span>
    </span>
  `,
  styles: [`
    :host { display: inline-flex; }
    .nfc-reader-icon {
      position: relative;
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 36px;
      width: 36px;
      border: 1px solid #6c757d;
      border-radius: 6px;
      background: #6c757d;
      color: #fff;
      line-height: 1;
    }
    svg {
      width: 20px;
      height: 20px;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.8;
      stroke-linecap: round;
    }
    .nfc-reader-label { font-size: 7px; font-weight: 700; letter-spacing: .03em; }
    .state-connected {
      border-color: var(--bs-success, #198754);
      background: var(--bs-success, #198754);
    }
    .state-paused {
      border-color: var(--bs-warning, #ffc107);
      background: var(--bs-warning, #ffc107);
      color: #343a40;
    }
    .state-paused svg { opacity: 0.35; }
    .state-paused::before {
      content: '❚❚';
      position: absolute;
      top: 4px;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 2px;
    }
  `],
})
export class NfcReaderIndicatorComponent {
  @Input() state: NfcIndicatorState = 'checking';
  @Input() description = 'État du lecteur NFC en cours de vérification';
  @Input() showTitle = true;
}
