import { parentPort, workerData } from 'node:worker_threads'
import { formatSelection } from './preview.js'

parentPort.postMessage(formatSelection(workerData.source, workerData.mode))
