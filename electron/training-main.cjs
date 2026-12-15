const { app, BrowserWindow, dialog, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { createTrainingServer, networkUrls } = require('./training-server.cjs');

let trainingServer;
let mainWindow;

app.commandLine.appendSwitch('enable-experimental-web-platform-features');
app.setAppUserModelId('fr.bridgeclubsaintorens.bcsto.training');

function configuredPort() {
  const argument = process.argv.find(value => value.startsWith('--port='));
  const value = argument ? argument.split('=', 2)[1] : process.env.BCSTO_TRAINING_PORT;
  const port = value ? Number.parseInt(value, 10) : 4200;
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 4200;
}

async function writeNetworkAddressFile(urls, port) {
  const lines = [
    'BCSTO FORMATION - ADRESSES DU POSTE HOTE',
    '',
    `Depuis ce PC : http://127.0.0.1:${port}`,
    ...(urls.length > 0
      ? ['Depuis le réseau du club :', ...urls]
      : ['Aucune adresse IPv4 réseau détectée.']),
    '',
    'Le poste hote et les PC clients doivent avoir acces a Internet pour la sandbox.',
  ];
  const besideExecutable = path.join(path.dirname(process.execPath), 'ADRESSE-BCSTO-FORMATION.txt');
  let destination = besideExecutable;
  try {
    await fs.promises.writeFile(destination, lines.join('\r\n'), 'utf8');
  } catch (error) {
    if (error.code !== 'EACCES' && error.code !== 'EPERM' && error.code !== 'EROFS') {
      throw error;
    }
    destination = path.join(app.getPath('userData'), 'ADRESSE-BCSTO-FORMATION.txt');
    await fs.promises.writeFile(destination, lines.join('\r\n'), 'utf8');
  }
  return destination;
}

function writeStartupLog(message) {
  const line = `${new Date().toISOString()} ${message}\n`;
  try {
    const destination = path.join(path.dirname(process.execPath), 'DEMARRAGE-BCSTO-FORMATION.log');
    fs.writeFileSync(destination, line, { encoding: 'utf8', flag: 'a' });
  } catch (error) {
    if (error.code !== 'EACCES' && error.code !== 'EPERM' && error.code !== 'EROFS') {
      throw error;
    }
    fs.writeFileSync(
      path.join(app.getPath('userData'), 'DEMARRAGE-BCSTO-FORMATION.log'),
      line,
      { encoding: 'utf8', flag: 'a' },
    );
  }
}

async function createTrainingWindow(port) {
  const urls = networkUrls(port);
  const networkDescription = urls.length > 0 ? urls[0] : 'réseau non détecté';

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 1024,
    minHeight: 720,
    title: `BCSTO FORMATION — ${networkDescription}`,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      partition: 'persist:bcsto-training',
    },
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}/back`);

  mainWindow.webContents.on('before-input-event', (_event, input) => {
    if (input.key === 'F12') {
      mainWindow.webContents.toggleDevTools();
    }
  });

  mainWindow.webContents.on('select-bluetooth-device', (event, deviceList, callback) => {
    event.preventDefault();
    const selected = deviceList.find(device =>
      /wisepad|bbpos|wp3/i.test(device.deviceName || '')
    ) || deviceList[0];
    if (selected) callback(selected.deviceId);
  });

  return writeNetworkAddressFile(urls, port);
}

function configurePermissions() {
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    permission === 'bluetooth' ? true : null
  );
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(permission === 'media' || permission === 'bluetooth');
  });
  session.defaultSession.setBluetoothPairingHandler((_details, callback) => {
    callback({ confirmed: true });
  });
}

app.whenReady().then(async () => {
  try {
    configurePermissions();
    const publicDir = app.isPackaged
      ? path.join(process.resourcesPath, 'web')
      : path.join(app.getAppPath(), 'dist', 'admin', 'browser');
    writeStartupLog(`Demarrage avec les fichiers web : ${publicDir}`);
    trainingServer = createTrainingServer(publicDir);
    const port = configuredPort();
    await new Promise((resolve, reject) => {
      trainingServer.once('error', reject);
      trainingServer.listen(port, '0.0.0.0', resolve);
    });
    const addressFile = await createTrainingWindow(port);
    console.info(`[BCSTO Formation] Adresse locale : http://127.0.0.1:${port}`);
    for (const url of networkUrls(port)) {
      console.info(`[BCSTO Formation] Adresse réseau : ${url}`);
    }
    console.info(`[BCSTO Formation] Adresses enregistrées dans ${addressFile}`);
  } catch (error) {
    writeStartupLog(`ERREUR: ${error.stack || error.message}`);
    await dialog.showErrorBox(
      'BCSTO Formation',
      `Impossible de démarrer la version portable.\n\n${error.message}`
    );
    app.quit();
  }
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  if (trainingServer?.listening) trainingServer.close();
});
