'use strict';

/**
 * Build build/icon.icns (and a 512px PNG for the tray/about box) from
 * build/icon.html.
 *
 * Run with:  npm run icon
 *
 * Renders the source art offscreen in Electron, then uses the system `sips`
 * and `iconutil` to produce a real .icns. Keeping the art as HTML means the
 * icon and the in-app orb share one gradient definition rather than drifting
 * apart as two hand-maintained assets.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { app, BrowserWindow, nativeTheme } = require('electron');

const BUILD = path.join(__dirname, '..', 'build');
const ICONSET = path.join(BUILD, 'icon.iconset');
const MASTER = path.join(BUILD, 'icon-1024.png');

/** name in the .iconset → pixel size */
const VARIANTS = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024],
];

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  // The art is fixed-palette; don't let the host appearance leak in.
  nativeTheme.themeSource = 'light';

  const win = new BrowserWindow({
    width: 1024,
    height: 1024,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true },
  });

  await win.loadFile(path.join(BUILD, 'icon.html'));
  await new Promise((r) => setTimeout(r, 900));

  const image = await win.webContents.capturePage();
  fs.writeFileSync(MASTER, image.toPNG());
  console.log(`rendered ${path.relative(process.cwd(), MASTER)}`);

  fs.rmSync(ICONSET, { recursive: true, force: true });
  fs.mkdirSync(ICONSET, { recursive: true });

  for (const [name, size] of VARIANTS) {
    execFileSync('sips', [
      '-z',
      String(size),
      String(size),
      MASTER,
      '--out',
      path.join(ICONSET, name),
    ]);
  }
  console.log(`wrote ${VARIANTS.length} sizes`);

  execFileSync('iconutil', ['-c', 'icns', ICONSET, '-o', path.join(BUILD, 'icon.icns')]);
  // electron-builder also likes a plain 512 PNG alongside the .icns.
  execFileSync('sips', ['-z', '512', '512', MASTER, '--out', path.join(BUILD, 'icon.png')]);

  fs.rmSync(ICONSET, { recursive: true, force: true });
  fs.rmSync(MASTER, { force: true });

  console.log('built build/icon.icns and build/icon.png');
  app.quit();
});
