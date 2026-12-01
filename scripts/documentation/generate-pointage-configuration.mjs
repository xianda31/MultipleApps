import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pptxgen from 'pptxgenjs';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const pptxPath = path.join(root, 'docs', 'documentation', 'sources', 'BCSTO_configuration_pointage.pptx');
const imagePath = path.join(root, 'projects', 'admin', 'src', 'assets', 'documentation', 'images', 'configuration-postes-nfc.png');
const width = 13.333;
const height = 7.5;
const colors = {
  background: 'F7FAF8', text: '243228', muted: '53685B', green: '176135',
  blue: '205A83', purple: '655397', border: 'CCDCD2', white: 'FFFFFF',
  warning: 'FFF4DE', warningText: '754D0C', cloud: 'E8F3EC',
};

const pptx = new pptxgen();
pptx.layout = 'LAYOUT_WIDE';
pptx.author = 'BCSTO';
pptx.subject = 'Configuration du pointage NFC et des postes de vente';
pptx.title = 'BCSTO - Configuration des postes au club';
const slide = pptx.addSlide();
slide.background = { color: colors.background };
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900" viewBox="0 0 ${width} ${height}">`,
  `<rect width="${width}" height="${height}" fill="#${colors.background}"/>`,
];
const escape = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function box(x, y, w, h, fill, border = fill) {
  slide.addShape(pptx.ShapeType.roundRect, {
    x, y, w, h, rectRadius: 0.12,
    line: { color: border, width: 1 }, fill: { color: fill },
  });
  svg.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx=".12" fill="#${fill}" stroke="#${border}" stroke-width=".014"/>`);
}

function line(x1, y1, x2, y2, color = colors.border, thickness = 1.4) {
  slide.addShape(pptx.ShapeType.line, {
    x: x1, y: y1, w: x2 - x1, h: y2 - y1, line: { color, width: thickness },
  });
  svg.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#${color}" stroke-width="${thickness / 72}"/>`);
}

function text(value, x, y, w, h, size, color, options = {}) {
  const align = options.center ? 'center' : 'left';
  slide.addText(value, {
    x, y, w, h, fontFace: 'Aptos', fontSize: size, color, bold: !!options.bold,
    align, valign: 'mid', margin: 0, breakLine: false,
  });
  const anchor = options.center ? 'middle' : 'start';
  const textX = options.center ? x + w / 2 : x;
  svg.push(`<text x="${textX}" y="${y + h / 2}" dominant-baseline="central" text-anchor="${anchor}" font-family="Arial, sans-serif" font-size="${size / 72}" font-weight="${options.bold ? 700 : 400}" fill="#${color}">${escape(value)}</text>`);
}

text('Pointage et encaissement au club', 0.34, 0.22, 12.65, 0.48, 27, colors.text, { bold: true });
text('Faible demande ou affluence : adapter les postes, conserver une seule badgeuse', 0.35, 0.78, 12.6, 0.28, 16, colors.muted);

box(0.32, 1.3, 3.75, 2.0, colors.white, colors.border);
text('POSTE 1 · POINTAGE', 0.55, 1.49, 3.27, 0.32, 17, colors.green, { bold: true });
text('Pointage · Manuel ou NFC', 0.55, 1.91, 3.27, 0.3, 17, colors.text, { bold: true });
text('Faible demande : opérateur.', 0.55, 2.32, 3.27, 0.28, 15.5, colors.text);
text('Affluence : NFC, page ouverte.', 0.55, 2.72, 3.27, 0.28, 15.5, colors.text);

box(4.79, 1.3, 3.75, 2.0, colors.white, colors.border);
text('TABLETTE · ppBCSTO', 5.02, 1.49, 3.27, 0.32, 17, colors.blue, { bold: true });
text('Passerelle Bluetooth', 5.02, 1.91, 3.27, 0.3, 17, colors.text, { bold: true });
text('Relaie les lectures et les', 5.02, 2.32, 3.27, 0.28, 15.5, colors.text);
text('demandes de paiement.', 5.02, 2.72, 3.27, 0.28, 15.5, colors.text);

box(9.26, 1.3, 3.75, 2.0, colors.white, colors.border);
text('POSTE 2 · FACULTATIF', 9.49, 1.49, 3.27, 0.32, 17, colors.purple, { bold: true });
text('Boutique + pointage manuel', 9.49, 1.91, 3.27, 0.3, 16, colors.text, { bold: true });
text('Un opérateur : espèces, ventes', 9.49, 2.32, 3.27, 0.28, 15.5, colors.text);
text('et traitement des refus NFC.', 9.49, 2.72, 3.27, 0.28, 15.5, colors.text);

box(0.32, 3.57, 3.75, 0.77, 'EDF5EF');
text('Écran géant : copie du poste 1', 0.47, 3.78, 3.45, 0.3, 15.5, colors.green, { center: true, bold: true });
box(4.79, 3.57, 1.82, 0.77, 'EAF2F9');
text('Lecteur NFC', 4.86, 3.78, 1.68, 0.3, 15.5, colors.blue, { center: true, bold: true });
box(6.72, 3.57, 1.82, 0.77, 'EAF2F9');
text('TPE WisePad', 6.79, 3.78, 1.68, 0.3, 15.5, colors.blue, { center: true, bold: true });
box(9.26, 3.57, 3.75, 0.77, 'F2EFF8');
text('Deux onglets · mode Manuel', 9.4, 3.78, 3.47, 0.3, 15.5, colors.purple, { center: true, bold: true });
line(2.2, 3.3, 2.2, 3.57, colors.green);
line(5.7, 3.3, 5.7, 3.57, colors.blue);
line(7.63, 3.3, 7.63, 3.57, colors.blue);
line(11.13, 3.3, 11.13, 3.57, colors.purple);

line(0.16, 3.0, 0.32, 3.0, colors.green);
line(0.16, 3.0, 0.16, 5.22, colors.green);
line(0.16, 5.22, 1.0, 5.22, colors.green);
line(6.665, 3.3, 6.665, 4.86, colors.blue);
line(13.01, 3.0, 13.17, 3.0, colors.purple);
line(13.17, 3.0, 13.17, 5.22, colors.purple);
line(12.33, 5.22, 13.17, 5.22, colors.purple);
box(1.0, 4.86, 11.33, 0.72, colors.cloud);
text('Internet · backend BCSTO / AppSync : pointages, lectures et demandes TPE', 1.18, 5.06, 10.97, 0.3, 16, colors.green, { center: true, bold: true });

box(0.32, 5.78, 12.69, 1.4, colors.warning);
text('FAIBLE DEMANDE', 0.55, 5.9, 2.28, 0.3, 15.5, colors.warningText, { bold: true });
text('Un PC, un opérateur : pointage, espèces et ventes rapides.', 2.95, 5.9, 9.75, 0.3, 15.5, colors.warningText);
text('AFFLUENCE', 0.55, 6.28, 2.28, 0.3, 15.5, colors.warningText, { bold: true });
text('PC1 : badgeuse / écran · PC2 : un opérateur pour ventes et espèces.', 2.95, 6.28, 9.75, 0.3, 15.5, colors.warningText);
text('À FINALISER', 0.55, 6.66, 2.28, 0.3, 15.5, colors.warningText, { bold: true });
text('Recette multi-postes et affichage ; exclusivité NFC à développer.', 2.95, 6.66, 9.75, 0.3, 15.5, colors.warningText);
svg.push('</svg>');

slide.addNotes('Faible demande : un opérateur sur PC1, en mode Manuel ou NFC. Affluence : PC1 reste ouvert en NFC sur l’écran géant ; un opérateur sur PC2 utilise deux onglets, Boutique et pointage Manuel. Un second opérateur peut être nécessaire si la charge augmente. La fiche de refus reste à vérifier sur le grand écran et le verrou NFC exclusif est à développer. En attendant, un seul poste NFC et aucune utilisation simultanée de l’Espace NFC. Tous les postes et la tablette doivent utiliser le même environnement ; le TPE partagé doit être activé et n’accepte qu’un paiement à la fois. Ne pas relancer une vente incertaine sur un autre poste. La recette multi-postes et un paiement TPE accepté restent à réaliser.');
await pptx.writeFile({ fileName: pptxPath });
await sharp(Buffer.from(svg.join(''))).png().toFile(imagePath);
console.log(`Planche : ${pptxPath}`);
console.log(`Illustration : ${imagePath}`);
