const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const sandboxPath = path.join(root, 'amplify_outputs.json');
const productionPath = path.join(root, 'amplify_outputs.production.json');

function readJson(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Fichier Amplify requis absent : ${filePath}`);
  }
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

const sandboxOutputs = readJson(sandboxPath);
const productionOutputs = readJson(productionPath);

if (JSON.stringify(sandboxOutputs) === JSON.stringify(productionOutputs)) {
  throw new Error(
    'Construction formation refusée : amplify_outputs.json contient la configuration de production.'
  );
}

if (!sandboxOutputs.data?.url || !sandboxOutputs.auth?.user_pool_id) {
  throw new Error(
    'Construction formation refusée : amplify_outputs.json ne contient pas une sandbox Amplify complète.'
  );
}

console.log('[BCSTO Formation] Amplify outputs distincts de la production.');
