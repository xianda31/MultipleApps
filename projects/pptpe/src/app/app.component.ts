import { ChangeDetectorRef, Component, OnDestroy, OnInit, computed, inject } from '@angular/core';
import { CommonModule, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Amplify } from 'aws-amplify';
import { getCurrentUser, signIn, signOut, fetchAuthSession } from 'aws-amplify/auth';
import { generateClient } from 'aws-amplify/data';
import { post } from 'aws-amplify/api';
import {
  StripeTerminal,
  TerminalConnectTypes,
  TerminalEventsEnum,
  ConnectionStatus,
  SimulatedCardType,
  SimulateReaderUpdate,
  type ReaderInterface,
} from '@capacitor-community/stripe-terminal';
import sandboxOutputs from '../../../../amplify_outputs.json';
import productionOutputs from '../../../../amplify_outputs.production.json';
import { environment } from '../environments/environment';
import { checkedConnectionToken, parseDeploymentMode, stripeModes, type DeploymentMode } from '../environments/stripe-modes';
import type { Schema } from '../../../../amplify/data/resource';
import { SHARED_TPE_REQUEST_ID } from '../../../common/tpe-shared';
import { AcrBleReaderService } from './nfc/acr-ble-reader.service';
import { NfcRelayService } from './nfc/nfc-relay.service';

type AppState = 'checking-auth' | 'login' | 'scanning' | 'connecting' | 'connected' | 'processing' | 'error';

const modeKey = 'ppbcsto-environment';
const runtimeEnvironment = registerPlugin<{
  getMode(): Promise<{ mode: string }>;
  getBuildInfo(): Promise<{ version: string; versionCode: number; buildType: string }>;
  selectModeAndExit(options: { mode: DeploymentMode }): Promise<void>;
}>('RuntimeEnvironment');

interface Light {
  color: 'primary' | 'success' | 'warning' | 'danger' | 'secondary';
  label: string;
}

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, FormsModule, DecimalPipe],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.scss'],
})
export class AppComponent implements OnInit, OnDestroy {
  private cdr = inject(ChangeDetectorRef);
  private readonly stripeTerminal = StripeTerminal;
  private readonly acrReader = inject(AcrBleReaderService);
  private readonly nfcRelay = inject(NfcRelayService);
  state: AppState = 'checking-auth';
  mode: DeploymentMode | null = null;
  modeError = '';
  changingMode = false;
  signingOut = false;
  readerLabel = '';
  tpeBattery: { level: number; charging: boolean } | null = null;
  firmwareInstalling = false;
  firmwareWarning = '';
  firmwareProgress = 0;
  currentMemberName = '';
  currentAmountCents = 0;
  errorMessage = '';
  tokenError = '';
  loginEmail = '';
  loginPassword = '';
  showLoginPassword = false;
  appVersion = environment.buildDate;
  loginError = '';
  loginLoading = false;
  readonly acrState = this.acrReader.state;
  readonly acrScans = this.acrReader.scans;
  readonly acrReadError = this.acrReader.readError;
  readonly acrBattery = this.acrReader.battery;
  readonly relayConnected = this.nfcRelay.connected;
  readonly relayCollector = this.nfcRelay.collector;
  readonly relayLastReading = this.nfcRelay.lastReading;
  readonly relayActivity = computed(() => {
    const { status, tournament } = this.relayCollector();
    if (status !== 'active' && status !== 'paused') return 'Aucune fonction active';
    if (tournament.startsWith('Espace NFC — ')) return tournament;
    return tournament ? `Pointage — ${tournament}` : 'Pointage';
  });

  readonly readerLight = computed<Light>(() => {
    switch (this.acrState().status) {
      case 'ready': return { color: 'success', label: 'Prêt' };
      case 'read-error': return { color: 'warning', label: 'Lecture incomplète' };
      case 'scanning': return { color: 'warning', label: 'Recherche du lecteur…' };
      case 'not-found': return { color: 'danger', label: 'Lecteur introuvable' };
      case 'permission': return { color: 'danger', label: 'Autorisation Bluetooth requise' };
      case 'error': return { color: 'danger', label: 'Lecteur indisponible' };
      default: return { color: 'secondary', label: 'Arrêté' };
    }
  });

  readonly relayLight = computed<Light>(() => {
    if (!this.relayConnected()) return { color: 'secondary', label: 'Non relié (connexion requise)' };
    switch (this.nfcRelay.feedback()?.result) {
      case 'pending': return { color: 'warning', label: 'Vérification…' };
      case 'accepted': return { color: 'success', label: 'Accepté' };
      case 'refused': return { color: 'danger', label: 'Refusé' };
      case 'read': return { color: 'primary', label: 'Carte lue' };
      case 'unanswered': return { color: 'warning', label: 'Carte non traitée' };
    }
    switch (this.relayCollector().status) {
      case 'active': return { color: 'primary', label: 'Prêt' };
      case 'paused': return { color: 'secondary', label: 'Suspendu' };
      case 'stopped': return { color: 'secondary', label: 'Arrêté' };
      default: return { color: 'secondary', label: 'En attente d’une demande' };
    }
  });

  // Token cache — pré-fetché avant connectReader pour répondre instantanément au SDK
  private cachedToken: string | null = null;
  private cachedTokenAt = 0;
  private readonly TOKEN_TTL_MS = 4 * 60 * 1000;
  private readonly BLE_SETTLE_MS = 650;
  private readonly TPE_SCAN_TIMEOUT_MS = 12_000;
  private readonly TPE_CONNECT_TIMEOUT_MS = 90_000;
  private readonly FIRMWARE_WARNING_MS = 15 * 60_000;
  private readonly TPE_RETRY_DELAY_MS = 12_000;

  private client!: ReturnType<typeof generateClient<Schema>>;
  private tpeSessionId: string | null = null;
  private paymentRequestSub: any = null;
  private capacitorInitialized = false;
  private readonly processedPaymentIds = new Set<string>();
  private paymentClaimInFlight = false;
  private latestPaymentRequests: any[] = [];
  private heartbeatInterval: any = null;
  private resumeWatchdog: any = null;
  private tpeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private tpeConnectTimer: ReturnType<typeof setTimeout> | null = null;
  private tpeConnectTimeoutReject: ((error: Error) => void) | null = null;
  private firmwareWarningTimer: ReturnType<typeof setTimeout> | null = null;
  private lastResumeTime = 0;
  private tpeStarting = false;

  // ──────────────────────────────────────────────────────────
  // Lifecycle
  // ──────────────────────────────────────────────────────────

  ngOnInit(): void {
    void this.initialize();
  }

  private async initialize(): Promise<void> {
    try {
      if (Capacitor.isNativePlatform()) {
        const build = await runtimeEnvironment.getBuildInfo();
        this.appVersion = `${build.version} · ${build.buildType} · code ${build.versionCode}`;
      }
      const saved = Capacitor.isNativePlatform()
        ? (await runtimeEnvironment.getMode()).mode : localStorage.getItem(modeKey);
      this.mode = parseDeploymentMode(saved);
      if (sandboxOutputs.auth.user_pool_id === productionOutputs.auth.user_pool_id
        || sandboxOutputs.data.url === productionOutputs.data.url) {
        throw new Error('Les configurations Test et Production ne sont pas distinctes.');
      }
      const outputs = this.mode === 'test' ? sandboxOutputs : productionOutputs;
      Amplify.configure(outputs);

      // Enregistrer les API REST custom (custom.API → API.REST) comme dans admin/main.ts
      const amplifyConfig = Amplify.getConfig();
      const restApi = Object.fromEntries(
        Object.entries(outputs.custom['API'] as Record<string, any>).map(([name, cfg]) => [
          name,
          { ...cfg, endpoint: (cfg.endpoint as string).replace(/\/$/, '') },
        ]),
      );
      Amplify.configure(
        { ...amplifyConfig, API: { ...amplifyConfig.API, REST: restApi } },
        {
          API: {
            REST: {
              headers: async () => {
                const session = await fetchAuthSession();
                return {
                  Authorization: session.tokens?.idToken
                    ? session.tokens.idToken.toString()
                    : '',
                };
              },
            },
          },
        },
      );

      this.client = generateClient<Schema>();
      void this.acrReader.start();
      await this.checkAuth();
    } catch (error) {
      console.error('[ppBCSTO] Configuration impossible', error);
      this.modeError = error instanceof Error ? error.message : 'Configuration impossible.';
    }
  }

  async selectMode(mode: DeploymentMode): Promise<void> {
    if (this.state !== 'login' || this.loginLoading || this.changingMode || mode === this.mode) return;
    if (!window.confirm(`Passer en ${mode === 'test' ? 'Test (données de test, aucun paiement réel)' : 'Production (données et paiements réels)'} ? L’application devra être rouverte.`)) return;
    this.changingMode = true;
    this.modeError = '';
    try {
      if (Capacitor.isNativePlatform()) {
        await runtimeEnvironment.selectModeAndExit({ mode });
      } else {
        localStorage.setItem(modeKey, mode);
        window.location.reload();
      }
    } catch (error) {
      console.error('[ppBCSTO] Changement d’environnement impossible', error);
      this.modeError = error instanceof Error ? error.message : 'Changement d’environnement impossible.';
      this.changingMode = false;
    }
  }

  get canSignOut(): boolean {
    return !this.signOutBlockReason;
  }

  get signOutBlockReason(): string {
    if (this.signingOut) return 'Déconnexion du compte en cours…';
    if (this.firmwareInstalling) return 'Attendez la fin de la mise à jour du lecteur de paiement.';
    if (this.tpeStarting) return 'Attendez la fin de la connexion au lecteur de paiement.';
    if (this.paymentClaimInFlight || this.state === 'processing') return 'Terminez ou annulez le paiement en cours.';
    if (this.relayCollector().status === 'active') return 'Arrêtez ou suspendez le pointage ou la lecture depuis l’application admin.';
    if (this.nfcRelay.hasPendingReads) return 'Attendez la fin de la lecture de carte en cours.';
    return '';
  }

  ngOnDestroy(): void {
    this.paymentRequestSub?.unsubscribe();
    this.acrReader.stop();
    this.nfcRelay.detach();
    this.stopHeartbeat();
    this.clearResumeWatchdog();
    this.clearTpeRetry();
    this.clearTpeConnectTimer();
    this.clearFirmwareWarningTimer();
    // Fermeture propre : marquer la session comme déconnectée
    this.upsertTPESession('disconnected', '').catch(() => {});
  }

  onAcrRetry(): void {
    void this.acrReader.start();
  }

  // ──────────────────────────────────────────────────────────
  // Auth
  // ──────────────────────────────────────────────────────────

  private async checkAuth(): Promise<void> {
    try {
      const user = await getCurrentUser();
      this.tpeSessionId = user.userId; // ID déterministe = 1 session par user
      this.nfcRelay.attach(user.userId);
      await this.startTPE();
    } catch {
      this.state = 'login';
    }
  }

  async onLogin(): Promise<void> {
    if (this.loginLoading || this.changingMode) return;
    this.loginError = '';
    this.loginLoading = true;
    try {
      await signIn({ username: this.loginEmail, password: this.loginPassword });
      const user = await getCurrentUser();
      this.tpeSessionId = user.userId;
      this.nfcRelay.attach(user.userId);
      await this.startTPE();
    } catch (e: any) {
      this.loginError = e.message || 'Identifiants incorrects';
    } finally {
      this.loginLoading = false;
    }
  }

  async onSignOut(): Promise<void> {
    if (!this.canSignOut) return;
    this.signingOut = true;
    this.tpeBattery = null;
    this.paymentRequestSub?.unsubscribe();
    this.paymentRequestSub = null;
    this.stopHeartbeat();
    this.clearResumeWatchdog();
    this.clearTpeRetry();
    this.nfcRelay.detach();
    try {
      await this.upsertTPESession('disconnected', '');
      if (this.capacitorInitialized) {
        await StripeTerminal.disconnectReader();
      }
      await signOut();
      this.state = 'login';
      this.readerLabel = '';
      this.tpeSessionId = null;
      this.loginPassword = '';
      this.modeError = '';
      this.processedPaymentIds.clear();
      this.clearCachedConnectionToken();
    } catch (error) {
      console.error('[ppBCSTO] Déconnexion impossible', error);
      if (this.tpeSessionId) this.nfcRelay.attach(this.tpeSessionId);
      this.state = 'error';
      this.errorMessage = 'Déconnexion impossible. Vérifiez la connexion puis réessayez.';
      this.modeError = error instanceof Error ? error.message : 'Déconnexion impossible.';
    } finally {
      this.signingOut = false;
    }
  }

  // ──────────────────────────────────────────────────────────
  // TPE — initialisation et connexion BLE
  // ──────────────────────────────────────────────────────────

  private async startTPE(): Promise<void> {
    if (this.tpeStarting || this.firmwareInstalling || this.signingOut || !this.tpeSessionId) return;
    this.clearTpeRetry();
    this.tpeStarting = true;
    this.state = 'scanning';
    this.tpeBattery = null;
    this.errorMessage = '';
    try {
      await this.initCapacitor();
      // Clean up any residual session -- SDK is guaranteed initialized here
      await this.stripeTerminal.disconnectReader().catch(() => {});
      await this.upsertTPESession('scanning', '');

      const readers = await this.discoverReaders();
      if (readers.length === 0) {
        this.errorMessage = 'Aucun lecteur trouvé (12 s). Vérifiez que le WisePad 3 est allumé et à portée Bluetooth.';
        this.state = 'error';
        this.scheduleTpeRetry();
        await this.upsertTPESession('disconnected', '');
        return;
      }

      // Pré-charger le token pour que RequestedConnectionToken soit servi sans latence Lambda
      this.clearCachedConnectionToken();
      await this.getCachedConnectionToken();

      this.state = 'connecting';
      this.readerLabel = this.friendlyReaderLabel(readers[0]);

      try {
        const connectTimeout = new Promise<never>((_, reject) => {
          this.tpeConnectTimeoutReject = reject;
          this.armTpeConnectTimer();
        });
        await Promise.race([
          this.stripeTerminal.connectReader({
            reader: readers[0],
            autoReconnectOnUnexpectedDisconnect: true,
          }),
          connectTimeout,
        ]);
      } finally {
        this.clearTpeConnectTimer();
        this.tpeConnectTimeoutReject = null;
      }
      this.clearTpeRetry();
      this.state = 'connected';
      await this.upsertTPESession('connected', this.readerLabel);
      this.startHeartbeat();
      this.subscribePaymentRequests();
      this.cdr.detectChanges();

    } catch (e: any) {
      this.tpeBattery = null;
      this.errorMessage = e.message || 'Erreur initialisation TPE';
      this.state = 'error';
      this.scheduleTpeRetry();
      await this.upsertTPESession('disconnected', '');
      this.cdr.detectChanges();
    } finally {
      this.tpeStarting = false;
    }
  }

  // Demande explicite des permissions BLE runtime (Android 12+)
  private async initCapacitor(): Promise<void> {
    if (this.capacitorInitialized) return;

    await StripeTerminal.addListener(TerminalEventsEnum.BatteryLevel, ({ level, charging }) => {
      if (!this.tpeSessionId || this.signingOut || !['connecting', 'connected', 'processing'].includes(this.state)) return;
      this.updateTpeBattery(level, charging);
    });

    await StripeTerminal.addListener(TerminalEventsEnum.RequestedConnectionToken, async () => {
      console.log('[ppTPE] RequestedConnectionToken fired — fetching token...');
      try {
        const token = await this.takeConnectionToken();
        console.log('[ppTPE] Connection token fetched OK, longueur:', token?.length);
        this.tokenError = '';
        await StripeTerminal.setConnectionToken({ token });
      } catch (e: any) {
        const msg = e?.message || 'Erreur inconnue';
        console.error('[ppTPE] fetchConnectionToken ERREUR:', msg);
        this.tokenError = `Token: ${msg}`;
        this.cdr.detectChanges();
        await StripeTerminal.setConnectionToken({ token: '' });
      }
    });

    await StripeTerminal.addListener(TerminalEventsEnum.UnexpectedReaderDisconnect, async () => {
      if (this.signingOut || !this.tpeSessionId) return;
      console.warn('[ppTPE] UnexpectedReaderDisconnect');
      this.tpeBattery = null;
      this.stopHeartbeat();
      this.readerLabel = '';
      this.paymentRequestSub?.unsubscribe();
      this.paymentRequestSub = null;
      this.scheduleTpeRetry();
      await this.upsertTPESession('disconnected', '');
      this.state = 'scanning';
    });

    // Auto-reconnect BLE échoué → reprendre le scan
    await StripeTerminal.addListener(TerminalEventsEnum.ReaderReconnectFailed, async () => {
      if (this.signingOut || !this.tpeSessionId) return;
      console.warn('[ppTPE] ReaderReconnectFailed — reprise du scan');
      this.tpeBattery = null;
      this.stopHeartbeat();
      this.readerLabel = '';
      this.paymentRequestSub?.unsubscribe();
      this.paymentRequestSub = null;
      this.scheduleTpeRetry();
      await this.upsertTPESession('disconnected', '');
      this.state = 'scanning';
    });

    // Reconnect BLE lancé → stopper le heartbeat immédiatement
    // L'admin détecte la staleness dans les ~3 min sans attendre la fin du cycle de reconnect
    await StripeTerminal.addListener(TerminalEventsEnum.ReaderReconnectStarted, async () => {
      if (this.signingOut || !this.tpeSessionId) return;
      console.warn('[ppTPE] ReaderReconnectStarted — heartbeat suspendu');
      this.tpeBattery = null;
      this.cdr.detectChanges();
      this.stopHeartbeat();
      await this.upsertTPESession('scanning', '');
    });

    // Reconnect BLE réussi → reprendre le heartbeat
    await StripeTerminal.addListener(TerminalEventsEnum.ReaderReconnectSucceeded, async () => {
      if (this.signingOut || !this.tpeSessionId) return;
      console.log('[ppTPE] ReaderReconnectSucceeded — heartbeat repris');
      await this.upsertTPESession('connected', this.readerLabel);
      this.startHeartbeat();
    });

    await StripeTerminal.addListener(TerminalEventsEnum.StartInstallingUpdate, () => {
      console.log('[ppTPE] Mise à jour firmware WisePad 3 démarrée');
      this.onFirmwareUpdateStarted();
    });

    await StripeTerminal.addListener(TerminalEventsEnum.ReaderSoftwareUpdateProgress, ({ progress }) => {
      this.firmwareProgress = Math.round((progress ?? 0) * 100);
      this.cdr.detectChanges();
    });

    await StripeTerminal.addListener(TerminalEventsEnum.FinishInstallingUpdate, (args: any) => {
      if (args?.error) {
        console.error('[ppTPE] Mise à jour firmware ÉCHOUÉE:', args.error);
        this.tokenError = `Firmware: ${args.error}`;
        this.cdr.detectChanges();
      } else {
        console.log('[ppTPE] Mise à jour firmware WisePad 3 terminée');
      }
      this.onFirmwareUpdateFinished();
    });

    // Motif de déconnexion BLE (diagnostic)
    await StripeTerminal.addListener(TerminalEventsEnum.DisconnectedReader, ({ reason }: any) => {
      console.warn('[ppTPE] DisconnectedReader reason:', reason ?? 'none');
      if (reason && reason !== 'DISCONNECT_REQUESTED') {
        this.tokenError = `Déco: ${reason}`;
        this.cdr.detectChanges();
      }
    });

    // ConnectionStatusChange sert uniquement à confirmer le réveil BLE (watchdog + heartbeat).
    // Ne pas déclencher de reconnexion ici : cet événement ne distingue pas les
    // déconnexions attendues (disconnectReader) des inattendues → utiliser UnexpectedReaderDisconnect.
    await StripeTerminal.addListener(TerminalEventsEnum.ConnectionStatusChange, async ({ status }) => {
      console.log('[ppTPE] ConnectionStatusChange:', status);
      if (this.signingOut || !this.tpeSessionId) return;
      if (status === ConnectionStatus.Connected) {
        // Confirme la connexion BLE (y compris après réveil de veille)
        this.clearResumeWatchdog();
        this.tokenError = '';
        if (this.state === 'connected' || this.state === 'processing') {
          this.startHeartbeat(); // redémarre le timer suspendu pendant la veille
        }
      }
    });

    // Watchdog au réveil : si aucun ConnectionStatus(Connected) dans les 5s → forcer reconnexion
    // Couvre le cas où les events SDK ont été perdus pendant la mise en veille Android
    document.addEventListener('resume', () => {
      if (this.signingOut || this.firmwareInstalling || !this.tpeSessionId) return;
      const now = Date.now();
      if (now - this.lastResumeTime < 1000) return; // débounce Capacitor double-fire
      this.lastResumeTime = now;
      if (!this.firmwareInstalling && (this.state === 'connected' || this.state === 'processing')) {
        // Heartbeat immédiat pour éviter la détection de staleness côté shop
        this.upsertTPESession('connected', this.readerLabel).catch(() => {});
        console.warn('[ppTPE] App resumed — watchdog BLE 5s démarré');
        this.clearResumeWatchdog();
        this.resumeWatchdog = setTimeout(async () => {
          if (!this.firmwareInstalling && (this.state === 'connected' || this.state === 'processing')) {
            console.warn('[ppTPE] Watchdog: aucune confirmation BLE → forcer reconnexion');
            this.tpeBattery = null;
            this.stopHeartbeat();
            this.readerLabel = '';
            this.paymentRequestSub?.unsubscribe();
            this.paymentRequestSub = null;
            await this.upsertTPESession('scanning', '');
            this.state = 'scanning';
            setTimeout(() => this.startTPE(), 500);
          }
        }, 5000);
      }
    });

    if (!this.mode) throw new Error('Environnement non sélectionné.');
    const stripeMode = stripeModes[this.mode];
    await new Promise<void>((resolve) => {
      StripeTerminal.addListener(TerminalEventsEnum.Loaded, () => {
        console.log('[ppTPE] StripeTerminal Loaded — SDK initialisé (isTest:', stripeMode.tpe_isTest, ')');
        resolve();
      });
      console.log('[ppTPE] StripeTerminal.initialize() appelé (isTest:', stripeMode.tpe_isTest, ')');
      StripeTerminal.initialize({ isTest: stripeMode.tpe_isTest });
    });

    this.capacitorInitialized = true;
  }

  private updateTpeBattery(level: number, charging: boolean): void {
    if (!Number.isFinite(level) || level < 0 || level > 1 || typeof charging !== 'boolean') {
      console.warn('[ppTPE] Niveau de batterie TPE invalide', level, charging);
      this.tpeBattery = null;
    } else {
      this.tpeBattery = { level: Math.round(level * 100), charging };
    }
    this.cdr.detectChanges();
  }

  private async discoverReaders(): Promise<ReaderInterface[]> {
    if (!this.mode) throw new Error('Environnement non sélectionné.');
    const stripeMode = stripeModes[this.mode];
    return new Promise<ReaderInterface[]>((resolve) => {
      let handle: any;

      const timer = setTimeout(() => {
        handle?.remove();
        StripeTerminal.cancelDiscoverReaders().catch((error) => {
          console.error('[ppTPE] Annulation du scan BLE impossible', error);
        });
        console.warn('[ppTPE] discoverReaders: timeout 12s — aucun lecteur BLE détecté');
        resolve([]);
      }, this.TPE_SCAN_TIMEOUT_MS);

      StripeTerminal.addListener(TerminalEventsEnum.DiscoveredReaders, ({ readers }) => {
        console.log('[ppTPE] DiscoveredReaders event reçu, lecteurs bruts:', JSON.stringify(readers));
        const candidates = (readers ?? []).filter(r =>
          environment.tpe_simulated ? true : !r.simulated
        );
        if (candidates.length === 0) {
          // Continuer le scan : seulement des simulateurs trouvés pour l'instant
          console.log('[ppTPE] DiscoveredReaders: lecteurs simulés ignorés, attente du WisePad 3...');
          return;
        }
        clearTimeout(timer);
        handle?.remove();
        StripeTerminal.cancelDiscoverReaders().catch(() => {}).finally(() => {
          setTimeout(() => resolve(candidates), this.BLE_SETTLE_MS);
        });
      }).then((h) => { handle = h; });

      if (environment.tpe_simulated) {
        StripeTerminal.setSimulatorConfiguration({
          simulatedCard: SimulatedCardType.Visa,
          update: SimulateReaderUpdate.None,
        }).catch(() => {});
      }

      const discoverOpts: any = {
        type: environment.tpe_simulated
          ? TerminalConnectTypes.Bluetooth  // simulated BLE (WPC30SIMULATOR) -- avoids S700 TLV bug
          : TerminalConnectTypes.Bluetooth,
        locationId: stripeMode.tpe_location_id,
      };
      console.log('[ppTPE] discoverReaders appelé avec options:', JSON.stringify(discoverOpts));

      // Vérification permission localisation (requise pour BLE physique sur Android < 12)
      if ('permissions' in navigator) {
        (navigator as any).permissions.query({ name: 'geolocation' }).then((r: any) => {
          console.log('[ppTPE] Permission geolocation état:', r.state); // granted / denied / prompt
        }).catch(() => {});
      }

      StripeTerminal.discoverReaders(discoverOpts).catch((e: any) => {
        console.error('[ppTPE] discoverReaders ERREUR:', e?.message);
      });
    });
  }

  async onRetry(): Promise<void> {
    this.errorMessage = '';
    await this.startTPE();
  }

  // ──────────────────────────────────────────────────────────
  // PaymentRequest — relay AppSync → TPE
  // ──────────────────────────────────────────────────────────

  private subscribePaymentRequests(): void {
    this.paymentRequestSub?.unsubscribe();
    // observeQuery = état initial + mises à jour temps réel
    this.paymentRequestSub = (this.client.models.PaymentRequest.observeQuery() as any).subscribe({
      next: ({ items }: any) => {
        this.latestPaymentRequests = items ?? [];
        this.processNextPaymentRequest();
      },
      error: (e: any) => console.warn('[ppTPE] PaymentRequest subscription error:', e?.message),
    });
  }

  private processNextPaymentRequest(): void {
    if (this.signingOut || this.paymentClaimInFlight || this.state !== 'connected') return;
    const pending = this.latestPaymentRequests.find(
      (pr: any) => pr.status === 'pending'
        && (!environment.tpe_shared_enabled || (pr.id === SHARED_TPE_REQUEST_ID && !!pr.reservationId))
        && !this.processedPaymentIds.has(this.paymentRequestKey(pr)),
    );
    if (pending) void this.handlePaymentRequest(pending);
  }

  private paymentRequestKey(pr: { id: string; reservationId?: string }): string {
    return environment.tpe_shared_enabled ? `${pr.id}:${pr.reservationId}` : pr.id;
  }

  private async handlePaymentRequest(pr: any): Promise<void> {
    if (this.signingOut || this.paymentClaimInFlight || this.state !== 'connected') return;
    if (environment.tpe_shared_enabled && (pr.id !== SHARED_TPE_REQUEST_ID || !pr.reservationId)) return;
    this.paymentClaimInFlight = true;
    this.processedPaymentIds.add(this.paymentRequestKey(pr));
    let paymentConfirmed = false;
    const claimCondition = environment.tpe_shared_enabled
      ? { and: [{ status: { eq: 'pending' } }, { reservationId: { eq: pr.reservationId } }] }
      : { status: { eq: 'pending' } };
    const resultCondition = environment.tpe_shared_enabled
      ? { condition: { and: [{ status: { eq: 'processing' } }, { reservationId: { eq: pr.reservationId } }] } }
      : undefined;

    try {
      try {
        const { data, errors } = await (this.client.models.PaymentRequest.update(
          { id: pr.id, status: 'processing' } as any,
          { condition: claimCondition } as any,
        ) as any);
        if (errors?.length || !data) {
          console.warn('[ppTPE] Demande non acquise; aucune collecte lancée', errors);
          return;
        }
      } catch (error) {
        console.warn('[ppTPE] Prise en charge non confirmée; aucune collecte lancée', error);
        return;
      }

      this.currentMemberName = pr.memberName;
      this.currentAmountCents = pr.amountCents;
      this.state = 'processing';
      this.cdr.detectChanges();

      // Utiliser la chaîne de Promises directement — plus fiable que les événements
      // ConfirmedPaymentIntent (Capacitor addListener est async, risque de race condition)
      await this.collectAndConfirmPayment(pr.clientSecret);
      paymentConfirmed = true;

      const { errors } = await (this.client.models.PaymentRequest.update(
        { id: pr.id, status: 'success' } as any, resultCondition as any,
      ) as any);
      if (errors?.length) {
        console.error('[ppTPE] update success error:', JSON.stringify(errors));
      } else {
        console.log('[ppTPE] Paiement confirmé — PaymentRequest mis à jour success');
      }

    } catch (e: any) {
      const msg: string = e?.message ?? 'Erreur TPE';
      console.warn('[ppTPE] handlePaymentRequest error:', msg);
      if (paymentConfirmed) {
        console.error('[ppTPE] Paiement confirmé mais résultat non publié; rapprochement nécessaire', pr.id);
        return;
      }
      const isCancelled = /annul|cancel/i.test(msg);
      try {
        const { errors } = await this.client.models.PaymentRequest.update({
          id: pr.id,
          status: isCancelled ? 'cancelled' : 'failed',
          errorMessage: msg,
        } as any, resultCondition as any);
        if (errors?.length) console.error('[ppTPE] Résultat TPE non publié:', errors);
      } catch (error) {
        console.error('[ppTPE] Résultat TPE non publié:', error);
      }
    } finally {
      this.paymentClaimInFlight = false;
      if (this.state === 'processing') {
        this.state = 'connected';
      }
      this.currentMemberName = '';
      this.currentAmountCents = 0;
      this.cdr.detectChanges();
      this.processNextPaymentRequest();
    }
  }

  private async collectAndConfirmPayment(clientSecret: string): Promise<void> {
    await StripeTerminal.collectPaymentMethod({ paymentIntent: clientSecret });
    await StripeTerminal.confirmPaymentIntent();
  }

  // ──────────────────────────────────────────────────────────
  // Heartbeat TTL — maintient la session "fraîche" toutes les 3 min
  // Permet à l'admin de détecter la perte de ppTPE en ≤ 3 min
  // ──────────────────────────────────────────────────────────

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatInterval = setInterval(async () => {
      if (this.state === 'connected' || this.state === 'processing') {
        // Vérifier que le SDK connaît toujours un reader connecté avant d'écrire 'connected'
        try {
          const { reader } = await StripeTerminal.getConnectedReader();
          if (reader) {
            this.upsertTPESession('connected', this.readerLabel).catch(() => {});
          } else {
            console.warn('[ppTPE] Heartbeat: getConnectedReader() = null malgré state=connected → déconnexion forcée');
            this.state = 'scanning';
            this.cdr.detectChanges();
            this.stopHeartbeat();
            this.scheduleTpeRetry();
            await this.upsertTPESession('disconnected', '');
          }
        } catch {
          // En cas d'erreur SDK, ne pas perturber — on garde l'état actuel
          this.upsertTPESession('connected', this.readerLabel).catch(() => {});
        }
      }
    }, 15 * 1000); // toutes les 15 secondes
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval !== null) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private scheduleTpeRetry(): void {
    if (this.tpeRetryTimer !== null || this.firmwareInstalling || this.signingOut || !this.tpeSessionId) return;
    console.info(`[ppTPE] Nouvelle tentative de connexion dans ${this.TPE_RETRY_DELAY_MS / 1000}s`);
    this.tpeRetryTimer = setTimeout(() => {
      this.tpeRetryTimer = null;
      if (this.tpeStarting) {
        this.scheduleTpeRetry();
        return;
      }
      void this.startTPE();
    }, this.TPE_RETRY_DELAY_MS);
  }

  private clearTpeRetry(): void {
    if (this.tpeRetryTimer !== null) {
      clearTimeout(this.tpeRetryTimer);
      this.tpeRetryTimer = null;
    }
  }

  private armTpeConnectTimer(): void {
    this.clearTpeConnectTimer();
    if (!this.tpeConnectTimeoutReject || this.firmwareInstalling) return;
    this.tpeConnectTimer = setTimeout(() => {
      this.tpeConnectTimer = null;
      this.tpeConnectTimeoutReject?.(new Error('Timeout connexion lecteur (90 s)'));
      void this.stripeTerminal.disconnectReader().catch((error) => {
        console.error('[ppTPE] Nettoyage après timeout de connexion impossible', error);
      });
    }, this.TPE_CONNECT_TIMEOUT_MS);
  }

  private clearTpeConnectTimer(): void {
    if (this.tpeConnectTimer !== null) {
      clearTimeout(this.tpeConnectTimer);
      this.tpeConnectTimer = null;
    }
  }

  private onFirmwareUpdateStarted(): void {
    this.firmwareInstalling = true;
    this.firmwareProgress = 0;
    this.firmwareWarning = '';
    this.clearTpeConnectTimer();
    this.clearTpeRetry();
    this.clearResumeWatchdog();
    this.clearFirmwareWarningTimer();
    this.firmwareWarningTimer = setTimeout(() => {
      this.firmwareWarning = 'La mise à jour prend plus de 15 minutes. Laissez le lecteur allumé et contactez le support Stripe.';
      this.cdr.detectChanges();
    }, this.FIRMWARE_WARNING_MS);
    this.cdr.detectChanges();
  }

  private onFirmwareUpdateFinished(): void {
    this.firmwareInstalling = false;
    this.firmwareProgress = 0;
    this.firmwareWarning = '';
    this.clearFirmwareWarningTimer();
    this.armTpeConnectTimer();
    if (!this.tpeStarting && (this.state === 'error' || this.state === 'scanning')) this.scheduleTpeRetry();
    this.cdr.detectChanges();
  }

  private clearFirmwareWarningTimer(): void {
    if (this.firmwareWarningTimer !== null) {
      clearTimeout(this.firmwareWarningTimer);
      this.firmwareWarningTimer = null;
    }
  }

  private clearResumeWatchdog(): void {
    if (this.resumeWatchdog !== null) {
      clearTimeout(this.resumeWatchdog);
      this.resumeWatchdog = null;
    }
  }

  // ──────────────────────────────────────────────────────────
  // TPESession AppSync
  // ──────────────────────────────────────────────────────────

  private async upsertTPESession(
    status: 'scanning' | 'connected' | 'disconnected',
    label: string,
  ): Promise<void> {
    if (!this.tpeSessionId) return;
    const ttl = Math.floor(Date.now() / 1000) + 3600;
    const payload = { id: this.tpeSessionId, status, readerLabel: label, ttl };
    try {
      // update() ne throw PAS en Amplify Gen2 si le record n'existe pas :
      // il retourne { errors } silencieusement → on vérifie explicitement
      const { errors } = await (this.client.models.TPESession.update(payload as any) as any);
      if (errors?.length) {
        // Record inexistant (purgé par DynamoDB TTL ou première utilisation)
        await (this.client.models.TPESession.create(payload as any) as any);
      }
    } catch (e: any) {
      console.warn('[ppTPE] TPESession upsert error:', e?.message);
    }
  }

  /** Traduit le deviceType Stripe en libellé lisible. */
  private friendlyReaderLabel(reader: ReaderInterface): string {
    const dt = (reader as any).deviceType as string ?? '';
    const map: Record<string, string> = {
      chipper2X: 'WisePad 3', chipper2x: 'WisePad 3', wisepad3: 'WisePad 3',
      stripeS700: 'Stripe S700', wisePosE: 'WisePOS E',
    };
    return map[dt] ?? reader.label ?? reader.serialNumber ?? 'TPE';
  }

  // ──────────────────────────────────────────────────────────
  // Stripe connection token
  // ──────────────────────────────────────────────────────────

  private async getCachedConnectionToken(): Promise<string> {
    if (this.cachedToken && Date.now() - this.cachedTokenAt < this.TOKEN_TTL_MS) {
      console.log('[ppTPE] Connection token servi depuis cache');
      return this.cachedToken;
    }
    const token = await this.fetchConnectionToken();
    this.cachedToken = token;
    this.cachedTokenAt = Date.now();
    return token;
  }

  private async takeConnectionToken(): Promise<string> {
    const token = await this.getCachedConnectionToken();
    this.clearCachedConnectionToken();
    return token;
  }

  private clearCachedConnectionToken(): void {
    this.cachedToken = null;
    this.cachedTokenAt = 0;
  }

  private async fetchConnectionToken(): Promise<string> {
    const session = await fetchAuthSession();
    const token = session.tokens?.accessToken?.toString();
    if (!token) throw new Error('No auth token');
    const restOp = post({
      apiName: 'ffbProxyApi',
      path: '/api/stripe/connection-token',
      options: {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: {} as any,
      },
    });
    const { body } = await restOp.response;
    const json: unknown = JSON.parse(await body.text());
    if (!this.mode) throw new Error('Environnement non sélectionné.');
    return checkedConnectionToken(json, this.mode);
  }
}
