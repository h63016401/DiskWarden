'use strict';
const {contextBridge,ipcRenderer}=require('electron');
// The popup can request navigation, never cleanup.
contextBridge.exposeInMainWorld('panel',{
  read:()=>ipcRenderer.invoke('tray:read'),
  listen:fn=>ipcRenderer.on('tray:state',(_,state)=>fn(state)),
  navigate:action=>ipcRenderer.send('tray:action',action),
});
