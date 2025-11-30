import express, { Request, Response } from 'express';
import http from 'http';
import { Server as SocketIOServer } from 'socket.io';
import fs from 'fs';
import path from 'path';

import { CaptureInfo, StreamClient } from './types';
import { PORT, CAPTURES_DIR } from './config';
import {
    getState,
    addClient,
    removeClient,
    cleanupDisconnectedClients,
    startCamera,
    stopCamera,
    closeAllClients,
    getLatestFrame
} from './camera';
import { capturePhoto } from './capture';
import {
    initFaceRecognition,
    detectFaces,
    registerFace,
    getRegisteredFaces,
    deleteFace,
    isReady as isFaceReady
} from './faces';

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server);

const FACE_DETECTION_INTERVAL = 1000;
let faceDetectionTimer: NodeJS.Timeout | null = null;
let lastDetectedFaces: { name: string | null; confidence: number }[] = [];

ensureCapturesDir();

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/captures', express.static(CAPTURES_DIR));

app.get('/stream.mjpg', (req: Request, res: Response) => {
    console.log('📹 New stream client connected');
    cleanupDisconnectedClients();

    try {
        res.writeHead(200, {
            'Content-Type': 'multipart/x-mixed-replace; boundary=--FRAME',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
            'Connection': 'close'
        });
    } catch {
        return;
    }

    const client: StreamClient = { res, id: Date.now() };
    addClient(client);

    const state = getState();
    if (!state.streamingCamera && !state.isStartingCamera) {
        startCamera();
    }

    startFaceDetection();

    const cleanup = () => {
        console.log('📹 Stream client disconnected');
        const state = getState();
        if (!state.isCapturing) {
            removeClient(client.id);
            const updated = getState();
            if (updated.clientCount === 0 && updated.streamingCamera) {
                stopCamera();
                stopFaceDetection();
            }
        }
    };

    req.on('close', cleanup);
    req.on('error', () => removeClient(client.id));
    res.on('error', () => removeClient(client.id));
});

app.get('/api/captures', (_req: Request, res: Response) => {
    fs.readdir(CAPTURES_DIR, (err, files) => {
        if (err) {
            console.error('Failed to read captures:', err);
            return res.status(500).json({ error: 'Failed to read captures' });
        }

        const captures: CaptureInfo[] = files
            .filter(f => f.endsWith('.jpg'))
            .map(file => {
                try {
                    const stats = fs.statSync(path.join(CAPTURES_DIR, file));
                    return { filename: file, path: `/captures/${file}`, timestamp: stats.mtime.getTime() };
                } catch {
                    return null;
                }
            })
            .filter((c): c is CaptureInfo => c !== null)
            .sort((a, b) => b.timestamp - a.timestamp);

        return res.json(captures);
    });
});

app.get('/api/faces', (_req: Request, res: Response) => {
    res.json(getRegisteredFaces());
});

io.on('connection', (socket) => {
    console.log('✓ Control client connected:', socket.id);

    socket.emit('facesDetected', lastDetectedFaces);
    socket.emit('registeredFaces', getRegisteredFaces());
    socket.emit('faceRecognitionReady', isFaceReady());

    socket.on('capture', () => {
        console.log('📸 Capture requested by', socket.id);
        capturePhoto(socket);
    });

    socket.on('registerFace', async (data: { name: string }) => {
        console.log('🧠 Face registration requested for:', data.name);
        
        const frame = getLatestFrame();
        if (!frame) {
            socket.emit('faceRegistered', { success: false, error: 'No camera frame available' });
            return;
        }

        const result = await registerFace(frame, data.name);
        socket.emit('faceRegistered', result);
        
        if (result.success) {
            io.emit('registeredFaces', getRegisteredFaces());
        }
    });

    socket.on('deleteFace', (data: { name: string }) => {
        console.log('🧠 Face deletion requested for:', data.name);
        const success = deleteFace(data.name);
        socket.emit('faceDeleted', { success, name: data.name });
        
        if (success) {
            io.emit('registeredFaces', getRegisteredFaces());
        }
    });

    socket.on('getRegisteredFaces', () => {
        socket.emit('registeredFaces', getRegisteredFaces());
    });

    socket.on('getStreamStatus', () => {
        cleanupDisconnectedClients();
        const state = getState();
        socket.emit('streamStatus', {
            active: state.streamingCamera !== null,
            clients: state.clientCount
        });
    });

    socket.on('disconnect', () => {
        console.log('✗ Control client disconnected:', socket.id);
    });
});

function startFaceDetection(): void {
    if (faceDetectionTimer || !isFaceReady()) return;

    console.log('🧠 Starting face detection');
    faceDetectionTimer = setInterval(async () => {
        const frame = getLatestFrame();
        if (!frame) return;

        try {
            const faces = await detectFaces(frame);
            lastDetectedFaces = faces.map(f => ({ name: f.name, confidence: f.confidence }));
            io.emit('facesDetected', lastDetectedFaces);
        } catch (err) {
            // Ignore detection errors
        }
    }, FACE_DETECTION_INTERVAL);
}

function stopFaceDetection(): void {
    if (faceDetectionTimer) {
        console.log('🧠 Stopping face detection');
        clearInterval(faceDetectionTimer);
        faceDetectionTimer = null;
        lastDetectedFaces = [];
    }
}

function ensureCapturesDir(): void {
    try {
        if (!fs.existsSync(CAPTURES_DIR)) {
            fs.mkdirSync(CAPTURES_DIR, { recursive: true });
        }
        fs.accessSync(CAPTURES_DIR, fs.constants.W_OK);
    } catch (err) {
        console.error('❌ Cannot access captures directory:', err);
        process.exit(1);
    }
}

function gracefulShutdown(signal: string): void {
    console.log(`\n🛑 ${signal} received, shutting down...`);

    stopFaceDetection();
    stopCamera();
    closeAllClients();

    server.close(() => {
        console.log('✓ Server closed');
        process.exit(0);
    });

    setTimeout(() => {
        console.error('⚠️ Forced shutdown');
        process.exit(1);
    }, 10000);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('uncaughtException', (err) => {
    console.error('❌ Uncaught Exception:', err);
    gracefulShutdown('uncaughtException');
});
process.on('unhandledRejection', (reason) => {
    console.error('❌ Unhandled Rejection:', reason);
});

async function main() {
    await initFaceRecognition();

    server.listen(PORT, '0.0.0.0', () => {
        console.log('==========================================');
        console.log(`🎥 Pi Camera Server Running`);
        console.log(`📡 http://<your-pi-ip>:${PORT}`);
        console.log(`📹 Stream: http://<your-pi-ip>:${PORT}/stream.mjpg`);
        console.log('==========================================');
    });

    server.on('error', (err: NodeJS.ErrnoException) => {
        console.error('❌ Server error:', err);
        if (err.code === 'EADDRINUSE') {
            console.error(`Port ${PORT} is already in use`);
            process.exit(1);
        }
    });
}

main();
