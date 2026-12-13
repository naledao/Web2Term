import { contextBridge, ipcRenderer } from 'electron'
import type { AppDialogApi } from '../shared/app-dialog'

const api: AppDialogApi = {
  onShow(listener) {
    ipcRenderer.once('app-dialog:show', (_event, options, appearance) => listener(options, appearance))
  },
  onAppearance(listener) {
    ipcRenderer.on('app-dialog:appearance', (_event, appearance) => listener(appearance))
  },
  choose: index => ipcRenderer.send('app-dialog:choose', index),
  fit: height => ipcRenderer.send('app-dialog:fit', height)
}

contextBridge.exposeInMainWorld('appDialog', api)
