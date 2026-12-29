'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {createHash,randomUUID} = require('node:crypto');

const MODES = Object.freeze({folder:'folder',workDir:'folder',sourceDir:'folder',source:'file',sourceFile:'file',rules:'rules',criteriaFiles:'rules'});
function browserError(message, status=400) { return Object.assign(new Error(message), {status}); }

function createPathBrowser({root=__dirname,home=os.homedir(),platform=process.platform,fsApi=fs,timeoutMs=5000,maxEntries=300,maxScanned=5000,roots:configuredRoots}={}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const key = value => platform === 'win32' ? value.toLowerCase() : value;
  const localAbsolute = value => typeof value === 'string' && value.length > 0 && value.length < 32760 && !/[\u0000-\u001f]/.test(value) && (platform === 'win32' ? /^[a-z]:[\\/]/i.test(value) : paths.isAbsolute(value));
  const normalize = value => paths.normalize(value);
  const rootPaths = [...new Set((configuredRoots || [
    platform === 'win32' ? (process.env.SystemDrive && /^[a-z]:$/i.test(process.env.SystemDrive) ? process.env.SystemDrive+'\\' : 'C:\\') : '/',
    localAbsolute(home) ? paths.parse(home).root : null,
    localAbsolute(root) ? paths.parse(root).root : null
  ]).filter(localAbsolute).map(normalize).map(key))];
  if (!rootPaths.length) throw new Error('경로 선택에 사용할 로컬 드라이브가 없습니다.');
  const within = value => rootPaths.some(base => key(value) === key(base) || key(value).startsWith(key(base.endsWith(paths.sep) ? base : base+paths.sep)));
  const safePath = value => {
    if (!localAbsolute(value)) throw browserError('이 선택 창에서는 로컬 폴더만 탐색할 수 있습니다. 네트워크 경로는 입력란에 직접 붙여넣어 주세요.');
    const normalized = normalize(value);
    if (!within(normalized)) throw browserError('이 선택 창에서는 사용자 폴더와 앱이 있는 로컬 드라이브를 탐색할 수 있습니다. 다른 경로는 입력란에 직접 붙여넣어 주세요.');
    return normalized;
  };
  const defaultDirectory = localAbsolute(home) && within(normalize(home)) ? normalize(home) : localAbsolute(root) && within(normalize(root)) ? normalize(root) : rootPaths[0];
  const shortcuts = [];
  if (localAbsolute(home) && within(normalize(home))) shortcuts.push({name:'내 사용자 폴더',path:normalize(home)});
  for (const localRoot of rootPaths) if (!shortcuts.some(item=>key(item.path)===key(localRoot))) shortcuts.push({name:platform==='win32'?localRoot.slice(0,2).toUpperCase()+' 드라이브':localRoot,path:localRoot});
  let inFlight = 0;

  async function list({directory,kind='folder',signal}={}) {
    const mode = MODES[kind];
    if (!mode) throw browserError('선택 종류가 올바르지 않습니다.');
    const requested = safePath(directory || defaultDirectory);
    if (signal?.aborted) throw browserError('경로 탐색을 취소했습니다.',499);
    if (inFlight >= 2) throw browserError('이전 폴더 응답을 기다리고 있습니다. 잠시 후 다시 선택하거나 경로를 직접 입력해 주세요.',429);
    inFlight++;
    let expired=false, timer, abort;
    const task = (async()=>{
      let current;
      try { current = safePath(await fsApi.realpath(requested)); }
      catch(error) { if(error.status)throw error;throw browserError('폴더를 열 수 없습니다. 경로와 접근 권한을 확인하거나 입력란에 직접 붙여넣어 주세요.',error.code==='ENOENT'?404:400); }
      if (expired) throw browserError('경로 탐색을 취소했습니다.',499);
      let handle;
      try { handle = await fsApi.opendir(current, {bufferSize:64}); }
      catch { throw browserError('폴더 목록을 읽을 수 없습니다. 다른 폴더를 선택하거나 경로를 직접 입력해 주세요.'); }
      const entries=[];
      let scanned=0, scanTruncated=false;
      try {
        for await (const entry of handle) {
          if (expired) break;
          scanned++;
          if (scanned > maxScanned) { scanTruncated=true;break; }
          // Junctions and symbolic links can point at unavailable network shares.
          // The direct path input remains available when users need those paths.
          if (entry.isSymbolicLink() || entry.name === '.' || entry.name === '..' || /[\u0000-\u001f]/.test(entry.name)) continue;
          const directoryEntry=entry.isDirectory();
          if (!directoryEntry && (mode === 'folder' || !entry.isFile())) continue;
          entries.push({name:entry.name,path:paths.join(current,entry.name),directory:directoryEntry});
        }
      } catch {
        throw browserError('폴더 목록을 읽는 중 응답이 끊겼습니다. 다시 선택하거나 경로를 직접 입력해 주세요.');
      } finally {
        try { await handle.close(); } catch(error) { if(error.code!=='ERR_DIR_CLOSED'&&error.code!=='ERR_DIR_CONCURRENT_OPERATION')throw error; }
      }
      if (expired) throw browserError('경로 탐색을 취소했습니다.',499);
      entries.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name,'ko',{numeric:true,sensitivity:'base'}));
      const parentCandidate=paths.dirname(current);
      return {current,parent:key(parentCandidate)===key(current)||!within(parentCandidate)?null:parentCandidate,entries:entries.slice(0,maxEntries),roots:shortcuts.map(item=>({...item})),truncated:scanTruncated||entries.length>maxEntries};
    })().finally(()=>{inFlight--;});
    const deadline = new Promise((_,reject)=>{
      timer=setTimeout(()=>{expired=true;reject(browserError('폴더 응답이 늦어 탐색을 멈췄습니다. 다른 폴더를 선택하거나 경로를 직접 입력해 주세요.',408));},timeoutMs);
      abort=()=>{expired=true;reject(browserError('경로 탐색을 취소했습니다.',499));};
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
    });
    try { return await Promise.race([task,deadline]); }
    finally { clearTimeout(timer);signal?.removeEventListener('abort',abort); }
  }
  return {list};
}

const defaultBrowser=createPathBrowser();

const NATIVE_PICKER_SOURCE = String.raw`
using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Diagnostics;
using System.Threading;
using System.Runtime.InteropServices;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace SparrowPathPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
  internal class FileOpenDialogClass { }
  [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IFileDialog {
    [PreserveSig] int Show(IntPtr owner);
    void SetFileTypes(uint count, IntPtr filters);
    void SetFileTypeIndex(uint index);
    void GetFileTypeIndex(out uint index);
    void Advise(IntPtr events, out uint cookie);
    void Unadvise(uint cookie);
    void SetOptions(uint options);
    void GetOptions(out uint options);
    void SetDefaultFolder(IShellItem folder);
    void SetFolder(IShellItem folder);
    void GetFolder(out IShellItem folder);
    void GetCurrentSelection(out IShellItem item);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
    void GetFileName(out IntPtr name);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string text);
    void GetResult(out IShellItem item);
    void AddPlace(IShellItem item, uint placement);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
    void Close(int result);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr filter);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  internal interface IShellItem {
    void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
    void GetParent(out IShellItem parent);
    void GetDisplayName(uint kind, out IntPtr name);
    void GetAttributes(uint mask, out uint attributes);
    void Compare(IShellItem item, uint hint, out int order);
  }
  internal static class Program {
    [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr window, int show);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)]
    private static extern void SHCreateItemFromParsingName(string name, IntPtr context, ref Guid iid, out IShellItem item);

    private static string SelectFolder(IntPtr owner, string initialDirectory) {
      IFileDialog dialog = (IFileDialog)new FileOpenDialogClass();
      IShellItem initial = null;
      IShellItem result = null;
      try {
        uint options;
        dialog.GetOptions(out options);
        // PICKFOLDERS | FORCEFILESYSTEM | PATHMUSTEXIST | NOCHANGEDIR.
        dialog.SetOptions(options | 0x20u | 0x40u | 0x800u | 0x8u);
        dialog.SetTitle("Sparrow · 작업할 폴더 선택");
        dialog.SetOkButtonLabel("폴더 선택");
        Guid client = new Guid("394287C0-93F4-4C8B-9003-A841A0D5A6F1");
        dialog.SetClientGuid(ref client);
        if (!String.IsNullOrEmpty(initialDirectory)) {
          try {
            Guid iid = new Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE");
            SHCreateItemFromParsingName(initialDirectory, IntPtr.Zero, ref iid, out initial);
            // Preserve Explorer's remembered selection, using this as the first default.
            dialog.SetDefaultFolder(initial);
          } catch { }
        }
        int response = dialog.Show(owner);
        if (response == unchecked((int)0x800704C7)) return null;
        Marshal.ThrowExceptionForHR(response);
        dialog.GetResult(out result);
        IntPtr name;
        result.GetDisplayName(0x80058000u, out name);
        try { return Marshal.PtrToStringUni(name); }
        finally { Marshal.FreeCoTaskMem(name); }
      } finally {
        if (result != null) Marshal.ReleaseComObject(result);
        if (initial != null) Marshal.ReleaseComObject(initial);
        Marshal.ReleaseComObject(dialog);
      }
    }

    [STAThread]
    private static int Main(string[] args) {
      if (args.Length != 5) return 2;
      string mode = args[0], initialDirectory = args[1], resultFile = args[2], readyFile = args[3];
      try {
        int parentId = Int32.Parse(args[4]);
        Thread parentWatch = new Thread(delegate() {
          try {
            using (Process parent = Process.GetProcessById(parentId)) parent.WaitForExit(185000);
          } catch { }
          // Closing the owning relay, or reaching the safety deadline, closes only this helper.
          Environment.Exit(3);
        });
        parentWatch.IsBackground = true;
        parentWatch.Start();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string[] selected = new string[0];
        using (Form owner = new Form()) {
          owner.Text = mode == "folder" ? "Sparrow · 폴더 선택" : "Sparrow · 파일 선택";
          owner.StartPosition = FormStartPosition.CenterScreen;
          owner.ClientSize = new Size(430, 80);
          owner.TopMost = true;
          owner.ShowInTaskbar = true;
          owner.FormBorderStyle = FormBorderStyle.FixedDialog;
          owner.MaximizeBox = false;
          owner.MinimizeBox = false;
          Label message = new Label();
          message.Dock = DockStyle.Fill;
          message.TextAlign = ContentAlignment.MiddleCenter;
          message.Text = "선택 창에서 경로를 고르세요. 취소하면 앱으로 돌아갑니다.";
          owner.Controls.Add(message);
          owner.Show();
          // Explicitly show the owner after the hidden process startup flag was consumed.
          ShowWindow(owner.Handle, 1);
          SetWindowPos(owner.Handle, new IntPtr(-1), 0, 0, 0, 0, 0x43);
          owner.Activate();
          SetForegroundWindow(owner.Handle);
          Application.DoEvents();
          File.WriteAllText(readyFile, "ready", new UTF8Encoding(false));
          if (mode == "folder") {
            string folder = SelectFolder(owner.Handle, initialDirectory);
            if (folder != null) selected = new string[] { folder };
          } else {
            using (OpenFileDialog dialog = new OpenFileDialog()) {
              dialog.Title = mode == "rules" ? "Sparrow · 작업 기준 파일 선택" : "Sparrow · 파일 선택";
              dialog.AutoUpgradeEnabled = true;
              dialog.Multiselect = mode == "rules";
              dialog.Filter = "모든 파일 (*.*)|*.*";
              dialog.RestoreDirectory = true;
              if (!String.IsNullOrEmpty(initialDirectory)) dialog.InitialDirectory = initialDirectory;
              if (dialog.ShowDialog(owner) == DialogResult.OK) selected = dialog.FileNames;
            }
          }
          owner.Close();
        }
        string json = new JavaScriptSerializer().Serialize(new { paths = selected, cancelled = selected.Length == 0 });
        File.WriteAllText(resultFile, json, new UTF8Encoding(false));
        return 0;
      } catch { return 1; }
    }
  }
}`;

function nativeError(message,status=503,code='NATIVE_PICKER_UNAVAILABLE') {
  return Object.assign(new Error(message),{status,code});
}

function createNativePathPicker({root=__dirname,runtime=path.join(root,'.runtime'),testMode=false,platform=process.platform,spawnProcess=spawn,startupMs=15000,dialogMs=180000}={}) {
  const cache = path.resolve(runtime,'native-picker');
  const sourceDigest = createHash('sha256').update(NATIVE_PICKER_SOURCE).digest('hex');
  const helperName = 'picker-'+sourceDigest.slice(0,20);
  let pending = null;

  async function plainDirectory(directory) {
    const item = await fs.lstat(directory);
    if (!item.isDirectory() || item.isSymbolicLink()) throw nativeError('선택 창의 임시 폴더를 확인할 수 없습니다.');
    const actual = await fs.realpath(directory);
    if (actual.toLowerCase() !== path.resolve(directory).toLowerCase()) throw nativeError('연결된 임시 폴더에서는 선택 창을 열 수 없습니다.');
  }
  async function plainFile(file) {
    const item = await fs.lstat(file);
    if (!item.isFile() || item.isSymbolicLink()) throw nativeError('선택 창 실행 파일을 확인할 수 없습니다.');
  }
  async function compilerPath() {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    for (const framework of ['Framework64','Framework']) {
      const candidate = path.join(systemRoot,'Microsoft.NET',framework,'v4.0.30319','csc.exe');
      try { await plainFile(candidate);return candidate; } catch { }
    }
    throw nativeError('Windows 선택 창을 준비할 수 없습니다. 경로를 직접 입력해 주세요.');
  }
  function runCompiler(command,args,signal,job) {
    return new Promise((resolve,reject)=>{
      let child,settled=false,timer,closeGuard,timedOut=false;
      function finish(error) {
        if(settled)return;
        settled=true;clearTimeout(timer);clearTimeout(closeGuard);signal.removeEventListener('abort',abort);
        error?reject(error):resolve();
      }
      const abort=()=>{
        try{child?.kill();}catch{}
        if(!closeGuard)closeGuard=setTimeout(()=>finish(nativeError('선택 창 준비를 종료하는 중입니다. 잠시 뒤 다시 선택해 주세요.',408)),1500);
      };
      if(signal.aborted){finish(nativeError('선택을 취소했습니다.',499,'NATIVE_PICKER_CANCELLED'));return;}
      try { child=spawnProcess(command,args,{windowsHide:true,stdio:'ignore'});job.child=child; }
      catch { finish(nativeError('Windows 선택 창을 준비하지 못했습니다.'));return; }
      child.on('error',()=>finish(nativeError('Windows 선택 창을 준비하지 못했습니다.')));
      child.on('close',code=>{
        if(job.child===child)job.child=null;
        finish(signal.aborted?nativeError('선택을 취소했습니다.',499,'NATIVE_PICKER_CANCELLED'):timedOut?nativeError('선택 창 준비 시간이 지났습니다. 다시 선택해 주세요.',408):code===0?null:nativeError('Windows 선택 창을 준비하지 못했습니다.'));
      });
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();
      timer=setTimeout(()=>{timedOut=true;abort();},startupMs);
    });
  }
  async function prepareHelper(signal,job) {
    await plainDirectory(runtime);
    await fs.mkdir(cache,{recursive:true});
    await plainDirectory(cache);
    const executable=path.join(cache,helperName+'.exe');
    const checksum=path.join(cache,helperName+'.sha256');
    try {
      await plainFile(executable);await plainFile(checksum);
      const expected=(await fs.readFile(checksum,'utf8')).trim();
      if (/^[a-f0-9]{64}$/.test(expected) && createHash('sha256').update(await fs.readFile(executable)).digest('hex')===expected) return executable;
    } catch { }
    const id=randomUUID();
    const source=path.join(cache,id+'.cs');
    const compiled=path.join(cache,id+'.exe');
    try {
      await fs.writeFile(source,'\uFEFF'+NATIVE_PICKER_SOURCE,{encoding:'utf8',flag:'wx'});
      const command=await compilerPath();
      await runCompiler(command,['/nologo','/target:winexe','/optimize+','/out:'+compiled,'/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',source],signal,job);
      await plainFile(compiled);
      const digest=createHash('sha256').update(await fs.readFile(compiled)).digest('hex');
      await fs.rename(compiled,executable);
      const checksumTemp=path.join(cache,id+'.sha256');
      await fs.writeFile(checksumTemp,digest,{flag:'wx'});
      await fs.rename(checksumTemp,checksum);
      return executable;
    } finally {
      const cleanup=async()=>{
        for(const file of [source,compiled,path.join(cache,id+'.sha256')]) {
          try { await fs.unlink(file); } catch { }
        }
      };
      // A timeout may return before Windows has reported the child's termination.
      if(job.child)job.child.once('close',()=>{void cleanup();});
      else await cleanup();
    }
  }
  async function removeJob(directory) {
    if(path.dirname(directory)!==cache || !/^job-[a-f0-9-]{36}$/.test(path.basename(directory)))return;
    await plainDirectory(cache);await plainDirectory(directory);
    await fs.rm(directory,{recursive:true,force:true});
  }
  function showDialog(executable,mode,initialDirectory,directory,signal,job) {
    return new Promise((resolve,reject)=>{
      const resultFile=path.join(directory,'result.json'),readyFile=path.join(directory,'ready');
      let child,settled=false,opened=false,timeout,poll,lifetime,closeGuard,timedOut=false;
      const abort=()=>{
        try{child?.kill();}catch{}
        if(!closeGuard)closeGuard=setTimeout(()=>finish(nativeError('Windows 선택 창을 닫는 중입니다. 잠시 뒤 다시 선택해 주세요.',408)),1500);
      };
      function finish(error,value) {
        if(settled)return;
        settled=true;clearTimeout(timeout);clearTimeout(lifetime);clearTimeout(closeGuard);clearInterval(poll);
        signal.removeEventListener('abort',abort);
        error?reject(error):resolve(value);
      }
      if(signal.aborted){finish(null,{path:null,paths:[],cancelled:true});return;}
      try {child=spawnProcess(executable,[mode,initialDirectory,resultFile,readyFile,String(process.pid)],{windowsHide:true,stdio:'ignore'});job.child=child;}
      catch {finish(nativeError('Windows 선택 창을 열지 못했습니다.'));return;}
      child.on('error',()=>finish(nativeError('Windows 선택 창을 열지 못했습니다.')));
      child.on('close',async code=>{
        if(job.child===child)job.child=null;
        if(settled)return;
        if(signal.aborted){finish(null,{path:null,paths:[],cancelled:true});return;}
        if(timedOut){finish(nativeError(opened?'선택 시간이 지나 창을 닫았습니다. 다시 선택해 주세요.':'선택 창을 여는 시간이 지났습니다. 다시 선택해 주세요.',408));return;}
        if(code!==0){finish(nativeError('Windows 선택 창을 열지 못했습니다. 경로를 직접 입력할 수 있습니다.'));return;}
        try {
          await plainFile(resultFile);
          const stat=await fs.stat(resultFile);
          if(stat.size>1024*1024)throw new Error('oversized');
          const result=JSON.parse(await fs.readFile(resultFile,'utf8'));
          if(!Array.isArray(result.paths)||result.paths.length>20||typeof result.cancelled!=='boolean')throw new Error('invalid result');
          const selected=[...new Set(result.paths)];
          if(selected.some(value=>typeof value!=='string'||value.length>32760||/[\u0000-\u001f]/.test(value)||!path.win32.isAbsolute(value)))throw new Error('invalid path');
          if(result.cancelled){finish(null,{path:null,paths:[],cancelled:true});return;}
          if(!selected.length||(mode!=='rules'&&selected.length!==1))throw new Error('empty result');
          finish(null,{path:selected[0],paths:selected,cancelled:false});
        } catch {finish(nativeError('선택한 경로를 읽지 못했습니다. 다시 선택해 주세요.'));}
      });
      signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();
      const expire=()=>{timedOut=true;abort();};
      timeout=setTimeout(expire,startupMs);
      poll=setInterval(()=>{
        if(opened||settled)return;
        fs.access(readyFile).then(()=>{
          if(opened||settled)return;
          opened=true;clearTimeout(timeout);clearInterval(poll);
          lifetime=setTimeout(expire,dialogMs);
        }).catch(()=>{});
      },100);
    });
  }
  async function pick({kind='folder',directory='',signal}={}) {
    const mode=kind==='file'?'file':MODES[kind];
    if(!mode)throw browserError('선택 종류가 올바르지 않습니다.');
    if(testMode||platform!=='win32')throw nativeError('이 환경에서는 경로를 직접 입력하거나 앱 탐색기를 사용해 주세요.');
    if(pending)throw nativeError('이미 열린 Windows 선택 창에서 선택하거나 취소해 주세요.',409,'NATIVE_PICKER_BUSY');
    if(typeof directory!=='string'||directory.length>32760||/[\u0000-\u001f]/.test(directory)||(directory&&!path.win32.isAbsolute(directory)))throw browserError('선택 창의 시작 폴더가 올바르지 않습니다.');
    if(signal?.aborted)return {path:null,paths:[],cancelled:true};
    const job={controller:new AbortController(),child:null};
    pending=job;
    const forwardAbort=()=>job.controller.abort();
    signal?.addEventListener('abort',forwardAbort,{once:true});
    if(signal?.aborted)forwardAbort();
    let jobDirectory;
    try {
      const executable=await prepareHelper(job.controller.signal,job);
      if(job.controller.signal.aborted)return {path:null,paths:[],cancelled:true};
      jobDirectory=path.join(cache,'job-'+randomUUID());
      await fs.mkdir(jobDirectory);
      return await showDialog(executable,mode,directory,jobDirectory,job.controller.signal,job);
    } catch(error) {
      if(job.controller.signal.aborted)return {path:null,paths:[],cancelled:true};
      if(error.status)throw error;
      throw nativeError('Windows 선택 창을 준비하지 못했습니다. 경로를 직접 입력할 수 있습니다.');
    } finally {
      signal?.removeEventListener('abort',forwardAbort);
      const cleanup=async()=>{
        if(jobDirectory){try{await removeJob(jobDirectory);}catch{}}
        if(pending===job)pending=null;
      };
      if(job.child)job.child.once('close',()=>{void cleanup();});
      else await cleanup();
    }
  }
  function cancel() {
    if(!pending)return false;
    const job=pending;
    job.controller.abort();
    try{job.child?.kill();}catch{}
    return true;
  }
  return {pick,cancel,isOpen:()=>Boolean(pending)};
}

module.exports={createPathBrowser,createNativePathPicker,listDirectory:options=>defaultBrowser.list(options)};
