import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { Socket } from 'socket.io';
import { CaptureResponse } from './types';
import { CAPTURE_TIMEOUT, CAPTURES_DIR } from './config';
import {
    getState,
    setCapturing,
    stopCamera,
    startCamera,
    cleanupDisconnectedClients
} from './camera';

export function capturePhoto(socket: Socket): void {
    const state = getState();

    if (state.isCapturing) {
        socket.emit('captureComplete', { success: false, error: 'Capture already in progress' });
        return;
    }

    try {
        fs.accessSync(CAPTURES_DIR, fs.constants.W_OK);
    } catch {
        socket.emit('captureComplete', { success: false, error: 'Captures directory not accessible' });
        return;
    }

    const wasStreaming = state.streamingCamera !== null;
    setCapturing(true);

    if (wasStreaming) {
        console.log('📸 Stopping stream for capture...');
        stopCamera();
        setTimeout(() => runCapture(socket, wasStreaming), 500);
    } else {
        runCapture(socket, wasStreaming);
    }
}

function runCapture(socket: Socket, restartStream: boolean): void {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `capture_${timestamp}.jpg`;
    const filepath = path.join(CAPTURES_DIR, filename);

    console.log(`📸 Capturing: ${filename}`);

    const captureProcess = spawn('rpicam-still', [
        '-o', filepath,
        '--width', '1920',
        '--height', '1080',
        '--timeout', '100',
        '--nopreview'
    ], { stdio: ['ignore', 'pipe', 'pipe'] });

    let stderrOutput = '';

    const timeout = setTimeout(() => {
        if (!captureProcess.killed) {
            console.warn('⚠️ Capture timeout');
            captureProcess.kill('SIGKILL');
            finishCapture(socket, { success: false, error: 'Capture timeout' }, restartStream);
        }
    }, CAPTURE_TIMEOUT);

    captureProcess.stderr?.on('data', (data: Buffer) => {
        stderrOutput += data.toString();
    });

    captureProcess.on('error', (err) => {
        clearTimeout(timeout);
        console.error('❌ Capture spawn error:', err.message);
        finishCapture(socket, { success: false, error: `Failed to start capture: ${err.message}` }, restartStream);
    });

    captureProcess.on('close', (code) => {
        clearTimeout(timeout);

        if (code === 0) {
            verifyCapture(socket, filepath, filename, restartStream);
        } else {
            const errorMsg = stderrOutput.trim() || `Capture exited with code ${code}`;
            console.error('❌ Capture failed:', errorMsg);
            finishCapture(socket, { success: false, error: errorMsg }, restartStream);
        }
    });
}

function verifyCapture(socket: Socket, filepath: string, filename: string, restartStream: boolean): void {
    // Brief delay for filesystem sync
    setTimeout(() => {
        try {
            if (!fs.existsSync(filepath)) {
                finishCapture(socket, { success: false, error: 'File was not created' }, restartStream);
                return;
            }

            const stats = fs.statSync(filepath);
            if (stats.size === 0) {
                finishCapture(socket, { success: false, error: 'Captured file is empty' }, restartStream);
                return;
            }

            console.log(`✓ Captured: ${filename} (${stats.size} bytes)`);
            finishCapture(socket, {
                success: true,
                filename,
                path: `/captures/${filename}`,
                timestamp: Date.now()
            }, restartStream);

        } catch (err) {
            const message = err instanceof Error ? err.message : 'Unknown error';
            finishCapture(socket, { success: false, error: `Verification failed: ${message}` }, restartStream);
        }
    }, 100);
}

function finishCapture(socket: Socket, result: CaptureResponse, restartStream: boolean): void {
    socket.emit('captureComplete', result);
    setCapturing(false);

    if (restartStream) {
        setTimeout(() => {
            cleanupDisconnectedClients();
            const state = getState();
            if (state.clientCount > 0 && !state.streamingCamera && !state.isStartingCamera) {
                console.log(`📸 Restarting stream for ${state.clientCount} client(s)`);
                startCamera();
            }
        }, 500);
    }
}

