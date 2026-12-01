import { Component, Input } from '@angular/core';

export type NfcIndicatorState = 'connected' | 'checking' | 'refused' | 'paused' | 'disconnected';

@Component({
  selector: 'app-nfc-reader-indicator',
  standalone: true,
  template: `
    <img src="/ACR1555.jpg" class="nfc-reader-img"
      [class.state-connected]="state === 'connected'"
      [class.state-checking]="state === 'checking'"
      [class.state-refused]="state === 'refused'"
      [class.state-paused]="state === 'paused'"
      [class.state-disconnected]="state === 'disconnected'"
      [title]="description" [alt]="description">
  `,
  styles: [`
    :host { display: inline-flex; }
    .nfc-reader-img {
      height: 36px;
      width: 36px;
      object-fit: cover;
      border-radius: 6px;
      transition: filter .3s, box-shadow .3s, opacity .3s;
    }
    .state-connected {
      box-shadow: 0 0 0 2px #198754, 0 0 7px rgba(25, 135, 84, .4);
      animation: nfc-blink 3s ease-in-out infinite;
    }
    .state-checking { animation: nfc-scan-pulse 1.2s ease-in-out infinite; }
    .state-refused { box-shadow: 0 0 0 2px #dc3545; }
    .state-paused { filter: grayscale(100%); opacity: .65; }
    .state-disconnected { filter: grayscale(100%); opacity: .35; }
    @keyframes nfc-blink {
      0%, 85%, 100% { opacity: 1; }
      90% { opacity: .15; }
    }
    @keyframes nfc-scan-pulse {
      0%, 100% { opacity: .85; box-shadow: 0 0 0 2px rgba(255, 193, 7, .55); }
      50% { opacity: 1; box-shadow: 0 0 0 5px rgba(255, 193, 7, .7); }
    }
  `],
})
export class NfcReaderIndicatorComponent {
  @Input() state: NfcIndicatorState = 'checking';
  @Input() description = 'État du lecteur NFC en cours de vérification';
}
