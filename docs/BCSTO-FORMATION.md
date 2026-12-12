# BCSTO Formation — clé USB

## Avant la séance

- Copier **tout le dossier** `win-unpacked` sur une clé USB et lancer
  `BCSTO Formation.exe` sur un PC Windows du club.
- Vérifier le bandeau **BCSTO FORMATION** et utiliser des comptes de la sandbox.
- Chaque PC participant, y compris le PC hôte, doit avoir accès à Internet.
  La clé héberge l'interface : les comptes et les données restent sur AWS.
- Les données de formation sont celles de la sandbox courante, partagée avec
  ses autres utilisateurs. Les modifications y persistent : aucune remise à
  zéro automatique n'est prévue.

## Accès depuis un autre PC

Laisser la clé branchée et la fenêtre du PC hôte ouverte. Sur ce PC, ouvrir
PowerShell ou l'invite de commandes et saisir :

```powershell
ipconfig
```

Relever l'**adresse IPv4** de la carte Wi-Fi ou Ethernet reliée au réseau du
club. Sur un autre PC du même réseau, ouvrir par exemple
`http://192.168.1.10:4200`, en remplaçant l'adresse par celle du PC hôte.
Le port est `4200` par défaut. Les adresses détectées figurent aussi dans le
titre de la fenêtre et dans `ADRESSE-BCSTO-FORMATION.txt` à côté de
l'exécutable, si le dossier est accessible en écriture.

Si la connexion échoue, vérifier l'adresse, le réseau et le pare-feu Windows du
PC hôte. Autoriser l'application uniquement sur un réseau privé de confiance.
Ne pas exposer le port sur Internet. En fermant la fenêtre du PC hôte, les
autres postes perdent l'accès à l'interface.

La page est servie en **HTTP**, sans chiffrement ni authentification du serveur
sur le réseau local : un réseau compromis pourrait modifier la page transmise.
Les requêtes directes du navigateur vers AWS utilisent HTTPS. Certaines
fonctions exigeant un contexte sécurisé, comme les notifications ou certains
accès matériels, peuvent être indisponibles depuis les autres PC.

## Différences et précautions par rapport à la production

L'application reprend les écrans et parcours BCSTO, mais utilise les comptes,
données et paramètres de la sandbox au moment de la séance. La version du
frontend est celle qui a été construite sur la clé : la reconstruire après
mise à jour de l'application ou des outputs Amplify.

- **Mails et sondages : les envois ne sont pas simulés.** Un mailing peut
  atteindre les adresses sélectionnées et les destinataires en copie,
  y compris la copie configurée dans les paramètres. Utiliser uniquement des
  adresses de test maîtrisées et vérifier toutes les copies avant l'envoi.
- Un paiement Stripe de test réussi peut déclencher une **vraie confirmation
  par mail** à l'adresse de l'acheteur. La création de compte ou la
  réinitialisation de mot de passe peut aussi envoyer de vrais codes.
- Les notifications de crédit faible ou de carte de jeu épuisée ne sont pas
  envoyées par mail depuis cette version : elles sont consignées dans la console
  de diagnostic. En production, ces mails sont activés.
- Les liens de sondage envoyés depuis la formation utilisent l'adresse locale
  du poste hôte : ils ne sont généralement pas accessibles depuis Internet.
- **FFB :** certaines actions communiquent avec la vraie FFB, notamment les
  inscriptions et suppressions. Ne pas les utiliser sans vérification.
- **Maintenance :** CloneDB et Clone S3 restent accessibles selon les droits ;
  une mauvaise manipulation peut affecter la production.
- **Paiement :** régler ppBCSTO sur **Test** et vérifier le mode avant toute
  opération. Le terminal est physique ; un paiement accepté nécessite une
  carte de test. Ne jamais utiliser le mode Production pendant la formation.
- **Rapprochement et remboursements Stripe :** la version formation demande
  explicitement le mode **Test** sur ces deux pages, sans sélecteur Live.
  Les opérations ne sont pas fictives : elles consultent les transactions
  Stripe de test et peuvent créer des remboursements de test et des écritures
  dans la sandbox. Le backend sandbox doit être configuré avec une clé Stripe
  de test. Cela ne neutralise pas les envois de mails.
  Les anciennes clés USB peuvent encore demander le mode Live sur ces pages :
  les régénérer avec cette correction avant de les utiliser.

## Régénération par le responsable technique

Sur le poste de développement Windows, avec les dépendances du projet
installées et les outputs Amplify sandbox et production présents :

```powershell
.\scripts\build-bcsto-formation.ps1
```

Le résultat est `dist\bcsto-formation\win-unpacked`. Le script reconstruit le
dossier de sortie : fermer d'abord l'application correspondante et ne pas
y conserver de fichiers personnels. Il ne copie rien sur la clé USB.
Vérifier que `amplify_outputs.json` correspond bien à la sandbox souhaitée :
la comparaison automatique avec la production ne prouve pas à elle seule que
tous les services externes sont isolés.
