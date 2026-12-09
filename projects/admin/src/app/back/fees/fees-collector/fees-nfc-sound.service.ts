import { Injectable } from '@angular/core';
import { ToastService } from '../../../common/services/toast.service';

@Injectable({ providedIn: 'root' })
export class FeesNfcSoundService {
  private context?: AudioContext;
  private warned = false;

  constructor(private readonly toast: ToastService) {}

  get ready(): boolean {
    return this.context?.state === 'running';
  }

  prepare(): void {
    try {
      this.context ??= new AudioContext();
      if (this.context.state === 'suspended') {
        void this.context.resume().catch(error => this.warn(error));
      }
    } catch (error) {
      this.warn(error);
    }
  }

  play(accepted: boolean): void {
    const context = this.context;
    if (!context || context.state !== 'running') {
      this.warn(new Error('Audio indisponible ou bloqué par le navigateur.'));
      return;
    }
    try {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const now = context.currentTime;
      oscillator.type = 'sine';
      oscillator.frequency.value = accepted ? 880 : 330;
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (accepted ? 0.2 : 0.5));
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(now);
      oscillator.stop(now + (accepted ? 0.2 : 0.5));
      oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    } catch (error) {
      this.warn(error);
    }
  }

  private warn(error: unknown): void {
    console.warn('[Pointage NFC] Son indisponible :', error);
    if (this.warned) return;
    this.warned = true;
    this.toast.showWarning('Son du pointage', 'Le son du PC est indisponible. Vérifiez le navigateur et les haut-parleurs.');
  }
}
