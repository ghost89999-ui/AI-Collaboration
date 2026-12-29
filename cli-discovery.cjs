'use strict';
const fs = require('node:fs');
const path = require('node:path');

const PACKAGES = {codex:'@openai/codex',claude:'@anthropic-ai/claude-code'};

function envValue(env, name) {
  const key = Object.keys(env).find(key => key.toLowerCase() === name.toLowerCase());
  return key && typeof env[key] === 'string' ? env[key] : '';
}
function isFile(file) {
  try { return typeof file === 'string' && fs.statSync(file).isFile(); } catch { return false; }
}
function inside(parent, file) {
  const relative = path.relative(parent, file);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}
function nativeEntry(file, platform) {
  if (typeof file !== 'string' || !file || !path.isAbsolute(file) || !isFile(file)) return null;
  if (platform === 'win32') {
    if (!/\.exe$/i.test(file)) return null;
  } else {
    try { fs.accessSync(file, fs.constants.X_OK); } catch { return null; }
  }
  return {command:path.resolve(file),args:[]};
}
function findNative(base, name, depth) {
  const found = [];
  function walk(dir, left) {
    if (left < 0) return;
    let entries; try { entries = fs.readdirSync(dir, {withFileTypes:true}); } catch { return; }
    for (const item of entries) {
      const file = path.join(dir, item.name);
      if (item.isFile() && item.name.toLowerCase() === name.toLowerCase()) found.push(file);
      else if (item.isDirectory()) walk(file, left - 1);
    }
  }
  if (base && path.isAbsolute(base)) walk(base, depth);
  const mtime = file => { try { return fs.statSync(file).mtimeMs; } catch { return 0; } };
  return found.sort((a,b) => mtime(b)-mtime(a) || a.localeCompare(b));
}
function readConfig(root) {
  try {
    const file = path.join(root,'.runtime','tool-paths.json');
    if (!fs.statSync(file).isFile() || fs.statSync(file).size > 65536) return {};
    const value = JSON.parse(fs.readFileSync(file,'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
function npmEntry(shim, kind, nodePath, platform) {
  // Never execute a CMD wrapper or parse a shell command. Only the known package's
  // declared JavaScript entry may run through an existing Node executable.
  if (!/\.cmd$/i.test(shim) || !isFile(shim) || !nativeEntry(nodePath,platform)) return null;
  const shimDir = path.dirname(shim);
  const packageDirs = [path.join(shimDir,'node_modules',PACKAGES[kind])];
  if (path.basename(shimDir).toLowerCase() === '.bin') packageDirs.push(path.join(shimDir,'..',PACKAGES[kind]));
  for (const packageDir of packageDirs) {
    try {
      const metadataPath = path.join(packageDir,'package.json');
      const stat = fs.statSync(metadataPath);
      if (!stat.isFile() || stat.size > 262144) continue;
      const metadata = JSON.parse(fs.readFileSync(metadataPath,'utf8'));
      if (metadata.name !== PACKAGES[kind]) continue;
      const bin = typeof metadata.bin === 'string' ? metadata.bin : metadata.bin?.[kind];
      if (typeof bin !== 'string' || !bin || bin.includes('\0') || path.isAbsolute(bin) || path.win32.isAbsolute(bin) || !/\.(?:c?js|mjs)$/i.test(bin)) continue;
      const candidate = path.resolve(packageDir,bin);
      if (!inside(path.resolve(packageDir),candidate) || !isFile(candidate)) continue;
      const realPackageDir = fs.realpathSync(packageDir), realCandidate = fs.realpathSync(candidate);
      if (!inside(realPackageDir,realCandidate) || !isFile(realCandidate)) continue;
      return {command:path.resolve(nodePath),args:[realCandidate]};
    } catch { /* Missing, broken, or unsupported npm packages stay undiscovered. */ }
  }
  return null;
}

async function discoverClis({root=__dirname,env=process.env,platform=process.platform,nodePath=process.execPath}={}) {
  const config = readConfig(root);
  const home = envValue(env,'USERPROFILE') || envValue(env,'HOME');
  const local = envValue(env,'LOCALAPPDATA') || (home ? path.join(home,'AppData','Local') : '');
  const roaming = envValue(env,'APPDATA') || (home ? path.join(home,'AppData','Roaming') : '');
  const candidates = {codex:[],claude:[]};
  if (platform === 'win32') {
    if (local) {
      candidates.codex.push(...findNative(path.join(local,'Programs','OpenAI','Codex','bin'),'codex.exe',3));
      candidates.codex.push(...findNative(path.join(local,'OpenAI','Codex','bin'),'codex.exe',3));
    }
    if (home) {
      candidates.codex.push(path.join(home,'.local','bin','codex.exe'));
      candidates.claude.push(path.join(home,'.local','bin','claude.exe'));
    }
    if (roaming) candidates.claude.push(...findNative(path.join(roaming,'Claude','claude-code'),'claude.exe',4));
    if (local) {
      const packages = path.join(local,'Packages');
      let rows; try { rows = fs.readdirSync(packages,{withFileTypes:true}); } catch { rows = []; }
      for (const row of rows) if (row.isDirectory() && /^Claude_/i.test(row.name)) {
        candidates.claude.push(...findNative(path.join(packages,row.name,'LocalCache','Roaming','Claude','claude-code'),'claude.exe',4));
      }
    }
  } else if (home) {
    for (const kind of ['codex','claude']) candidates[kind].push(path.join(home,'.local','bin',kind));
  }
  const pathDirs = envValue(env,'PATH').split(platform === 'win32' ? ';' : path.delimiter).map(value => value.trim().replace(/^"(.*)"$/,'$1')).filter(value => value && path.isAbsolute(value));
  const result = {};
  for (const kind of ['codex','claude']) {
    let entry = nativeEntry(config[kind],platform);
    for (const file of candidates[kind]) { if (entry) break; entry = nativeEntry(file,platform); }
    for (const dir of pathDirs) {
      if (entry) break;
      entry = nativeEntry(path.join(dir,kind+(platform === 'win32'?'.exe':'')),platform);
      if (!entry && platform === 'win32') entry = npmEntry(path.join(dir,kind+'.cmd'),kind,nodePath,platform);
    }
    if (entry) result[kind] = entry;
  }
  return result;
}

module.exports = {discoverClis};
