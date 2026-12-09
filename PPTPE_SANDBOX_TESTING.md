# ppBCSTO — recette Test et Production

## Utilisation

La même application permet de choisir **Test** ou **Production** sur l'écran
de connexion. Le choix initial est Test et il reste enregistré sur la tablette.
Pour changer de mode, terminer toute opération en cours, toucher
**Déconnexion**, sélectionner l'autre mode, confirmer, puis rouvrir l'application.
Une authentification est nécessaire dans l'environnement choisi.

Test utilise la sandbox et Stripe test ; Production utilise l'application et
Stripe de production, avec de vrais paiements. Les comptes et données sont
distincts. Le mode Test ne simule pas le lecteur : ppBCSTO utilise le WisePad
physique. Le simulateur WisePad a déjà échoué avec le SDK et n'est pas une
solution de recette disponible.

Sans carte physique de test, vérifier la découverte et la connexion du lecteur,
l'affichage d'une demande de paiement et son annulation ; un paiement accepté
sur le WisePad ne peut pas être validé. Ne jamais lancer un paiement réel sans
accord. Avant de modifier des cartes dans l'Espace NFC, suspendre ou arrêter le
pointage NFC sur tous les postes concernés.

## Construction et déploiement

- `amplify_outputs.json` doit correspondre à la sandbox choisie.
- `amplify_outputs.production.json` doit correspondre à la production master.
  Ces deux fichiers générés ne sont pas versionnés. Recompiler si les outputs
  de la sandbox changent.
- Le backend `stripe-connection-token` doit être à jour dans chaque
  environnement : l'APK refuse un jeton dont le mode est absent ou incompatible.
- Sous Windows, le `postinstall` applique le correctif Bluetooth du plugin
  Stripe Terminal. Pour le vérifier ou le réappliquer :
  `.\scripts\patch-stripe-terminal-android.ps1`.

Le script suivant récupère les outputs master, construit et **installe** l'APK
sur la tablette connectée :

```powershell
.\scripts\deploy-pptpe-local-install.ps1 -BuildApk -Release
```

Il faut les droits AWS et la clé de signature release. Ne pas remplacer une
application installée sans accord. Si l'installation ADB est refusée par la
tablette, transférer l'APK puis utiliser l'installateur Android avec l'accord
de l'utilisateur, sans supprimer les applications existantes.

Le build release utilise l'identifiant `fr.bridgeclubsaintorens.ppbcsto`.
Le build debug, destiné à la recette temporaire, utilise
`fr.bridgeclubsaintorens.ppbcsto.debug` : il peut coexister avec la release et
les deux apparaissent sous le nom **ppBCSTO**. L'ancien ppTPE TEST est une
application distincte ; ne pas utiliser plusieurs applications simultanément
avec les mêmes lecteurs.
