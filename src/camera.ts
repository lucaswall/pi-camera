import { spawn, ChildProcess } from 'child_process';
import { StreamClient } from './types';
import {
    MAX_FRAME_BUFFER_SIZE,
    CAMERA_STARTUP_TIMEOUT,
    JPEG_START,
    JPEG_END,
    MJPEG_BOUNDARY
} from './config';

let streamingCamera: ChildProcess | null = null;
let streamClients: StreamClient[] = [];
let isStartingCamera = false;
let isCapturing = false;
let latestFrame: Buffer | null = null;
let frameCallback: ((frame: Buffer) => void) | null = null;

export function getState() {
    return {
        get streamingCamera() { return streamingCamera; },
        get isStartingCamera() { return isStartingCamera; },
        get isCapturing() { return isCapturing; },
        get clientCount() { return streamClients.length; }
    };
}

export function setCapturing(value: boolean): void {
    isCapturing = value;
}

export function addClient(client: StreamClient): void {
    streamClients.push(client);
}

export function removeClient(clientId: number): void {
    streamClients = streamClients.filter(c => c.id !== clientId);
}

export function cleanupDisconnectedClients(): void {
    streamClients = streamClients.filter(c => !c.res.destroyed && !c.res.closed);
}

function notifyClientsError(message: string): void {
    console.error(`🎥 Stream error: ${message}`);
    streamClients.forEach(client => {
        try {
            if (!client.res.destroyed) client.res.end();
        } catch { /* ignore */ }
    });
    streamClients = [];
}

export function startCamera(): void {
    if (isStartingCamera || streamingCamera) return;

    isStartingCamera = true;
    console.log('🎥 Starting camera process...');

    try {
        const camera = spawn('rpicam-vid', [
            '--timeout', '0',
            '--width', '640',
            '--height', '480',
            '--framerate', '30',
            '--codec', 'mjpeg',
            '--inline',
            '--nopreview',
            '-o', '-'
        ], { stdio: ['ignore', 'pipe', 'pipe'] });

        streamingCamera = camera;

        if (!camera.stdout) {
            throw new Error('Camera stdout is null');
        }

        let frameBuffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
        let hasReceivedData = false;

        const startupTimeout = setTimeout(() => {
            if (!hasReceivedData && streamingCamera === camera) {
                console.error('❌ Camera startup timeout');
                notifyClientsError('Camera failed to start');
                stopCamera();
            }
        }, CAMERA_STARTUP_TIMEOUT);

        camera.stdout.on('data', (chunk: Buffer) => {
            if (!hasReceivedData) {
                hasReceivedData = true;
                clearTimeout(startupTimeout);
                console.log('✓ Camera stream started');
            }

            if (frameBuffer.length + chunk.length > MAX_FRAME_BUFFER_SIZE) {
                console.warn('⚠️ Frame buffer overflow, resetting...');
                frameBuffer = Buffer.alloc(0);
            }

            frameBuffer = Buffer.concat([frameBuffer, chunk]);
            frameBuffer = processFrames(frameBuffer);
        });

        camera.stderr?.on('data', (data: Buffer) => {
            const msg = data.toString().trim();
            if (msg) console.error('🎥 Camera stderr:', msg);
        });

        camera.on('close', (code) => {
            clearTimeout(startupTimeout);
            console.log(`🎥 Camera process exited with code ${code}`);

            if (streamingCamera === camera) {
                streamingCamera = null;
                isStartingCamera = false;
            }

            if (code !== 0 && code !== null) {
                notifyClientsError(`Camera exited with code ${code}`);
            }
        });

        camera.on('error', (err) => {
            clearTimeout(startupTimeout);
            console.error('🎥 Camera error:', err.message);

            if (streamingCamera === camera) {
                streamingCamera = null;
                isStartingCamera = false;
            }
            notifyClientsError(`Camera error: ${err.message}`);
        });

        isStartingCamera = false;

    } catch (err) {
        isStartingCamera = false;
        streamingCamera = null;
        const message = err instanceof Error ? err.message : 'Unknown error';
        console.error('❌ Failed to start camera:', message);
        notifyClientsError(`Failed to start camera: ${message}`);
    }
}

function processFrames(buffer: Buffer<ArrayBufferLike>): Buffer<ArrayBufferLike> {
    let startIdx = 0;

    while (startIdx < buffer.length) {
        const jpegStart = buffer.indexOf(JPEG_START, startIdx);
        if (jpegStart === -1) break;

        const jpegEnd = buffer.indexOf(JPEG_END, jpegStart + 2);
        if (jpegEnd === -1) break;

        broadcastFrame(buffer.subarray(jpegStart, jpegEnd + 2));
        startIdx = jpegEnd + 2;
    }

    return startIdx > 0 ? buffer.slice(startIdx) : buffer;
}

function broadcastFrame(frame: Uint8Array): void {
    latestFrame = Buffer.from(frame);
    
    if (frameCallback) {
        frameCallback(latestFrame);
    }

    const activeClients: StreamClient[] = [];

    for (const client of streamClients) {
        if (client.res.destroyed || client.res.closed) continue;

        try {
            client.res.write(MJPEG_BOUNDARY);
            client.res.write(frame);
            client.res.write('\r\n');
            activeClients.push(client);
        } catch { /* client will be dropped */ }
    }

    streamClients = activeClients;
}

export function getLatestFrame(): Buffer | null {
    return latestFrame;
}

export function onFrame(callback: ((frame: Buffer) => void) | null): void {
    frameCallback = callback;
}

export function stopCamera(): void {
    const camera = streamingCamera;
    if (!camera) return;

    console.log('🎥 Stopping camera process...');
    streamingCamera = null;
    isStartingCamera = false;

    try {
        camera.kill('SIGTERM');

        setTimeout(() => {
            if (!camera.killed) {
                console.warn('⚠️ Force killing camera process...');
                camera.kill('SIGKILL');
            }
        }, 2000);
    } catch (err) {
        console.error('Error stopping camera:', err);
    }
}

export function closeAllClients(): void {
    streamClients.forEach(c => {
        try { c.res.end(); } catch { /* ignore */ }
    });
    streamClients = [];
}

