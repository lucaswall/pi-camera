import express, { Request, Response } from 'express';
import http from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server);

const PORT = 8000;

app.use(express.static(path.join(__dirname, '..', 'public')));

const capturesDir = path.join(__dirname, '..', 'captures');
if (!fs.existsSync(capturesDir)) {
    fs.mkdirSync(capturesDir, { recursive: true });
}
app.use('/captures', express.static(capturesDir));

// Types
interface StreamClient {
    res: Response;
    id: number;
}

interface CaptureInfo {
    filename: string;
    path: string;
    timestamp: number;
}

interface CaptureResponse {
    success: boolean;
    filename?: string;
    path?: string;
    timestamp?: number;
    error?: string;
}

interface StreamStatus {
    active: boolean;
    clients: number;
}

// Global camera process for streaming
let streamingCamera: ChildProcess | null = null;
let streamClients: StreamClient[] = [];

// MJPEG stream endpoint
app.get('/stream.mjpg', (req: Request, res: Response) => {
    console.log('📹 New stream client connected');
    
    res.writeHead(200, {
        'Content-Type': 'multipart/x-mixed-replace; boundary=--FRAME',
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        'Pragma': 'no-cache',
        'Expires': '0',
        'Connection': 'close'
    });

    const client: StreamClient = { res, id: Date.now() };
    streamClients.push(client);

    // Start camera if not already running
    if (!streamingCamera) {
        startCamera();
    }

    req.on('close', () => {
        console.log('📹 Stream client disconnected');
        streamClients = streamClients.filter(c => c.id !== client.id);
        
        // Stop camera if no clients
        if (streamClients.length === 0 && streamingCamera) {
            stopCamera();
        }
    });
});

function startCamera(): void {
    console.log('🎥 Starting camera process...');
    
    streamingCamera = spawn('rpicam-vid', [
        '--timeout', '0',
        '--width', '640',
        '--height', '480',
        '--framerate', '30',
        '--codec', 'mjpeg',
        '--inline',
        '--nopreview',
        '-o', '-'
    ], {
        stdio: ['ignore', 'pipe', 'ignore']
    });

    let frameBuffer = Buffer.alloc(0);
    
    streamingCamera.stdout?.on('data', (chunk: Buffer) => {
        frameBuffer = Buffer.concat([frameBuffer, chunk]);
        
        // MJPEG boundary markers
        const boundary = Buffer.from('--FRAME\r\nContent-Type: image/jpeg\r\n\r\n');
        const endMarker = Buffer.from('\r\n');
        
        // Look for JPEG markers (0xFFD8 = start, 0xFFD9 = end)
        let startIdx = 0;
        while (startIdx < frameBuffer.length) {
            const jpegStart = frameBuffer.indexOf(Buffer.from([0xFF, 0xD8]), startIdx);
            if (jpegStart === -1) break;
            
            const jpegEnd = frameBuffer.indexOf(Buffer.from([0xFF, 0xD9]), jpegStart + 2);
            if (jpegEnd === -1) break;
            
            // Extract complete JPEG frame
            const frame = frameBuffer.slice(jpegStart, jpegEnd + 2);
            
            // Send to all connected clients
            streamClients.forEach(client => {
                try {
                    client.res.write(boundary);
                    client.res.write(frame);
                    client.res.write(endMarker);
                } catch (err) {
                    const error = err as Error;
                    console.error('Error writing to client:', error.message);
                }
            });
            
            startIdx = jpegEnd + 2;
        }
        
        // Keep unprocessed data
        if (startIdx > 0) {
            frameBuffer = frameBuffer.slice(startIdx);
        }
    });

    streamingCamera.on('close', (code: number | null) => {
        console.log(`🎥 Camera process exited with code ${code}`);
        streamingCamera = null;
    });

    streamingCamera.on('error', (err: Error) => {
        console.error('🎥 Camera process error:', err);
        streamingCamera = null;
    });
}

function stopCamera(): void {
    if (streamingCamera) {
        console.log('🎥 Stopping camera process...');
        streamingCamera.kill('SIGTERM');
        streamingCamera = null;
    }
}

// Socket.IO for controls
io.on('connection', (socket: Socket) => {
    console.log('✓ Control client connected:', socket.id);
    
    socket.on('capture', () => {
        console.log('📸 Capturing image for', socket.id);
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `capture_${timestamp}.jpg`;
        const filepath = path.join(capturesDir, filename);
        
        const capture = spawn('rpicam-still', [
            '-o', filepath,
            '--width', '1920',
            '--height', '1080',
            '--timeout', '100',
            '--nopreview'
        ], {
            stdio: ['ignore', 'pipe', 'ignore']
        });
        
        capture.on('close', (code: number | null) => {
            if (code === 0) {
                console.log('✓ Image captured:', filename);
                const response: CaptureResponse = {
                    success: true,
                    filename: filename,
                    path: `/captures/${filename}`,
                    timestamp: Date.now()
                };
                socket.emit('captureComplete', response);
            } else {
                const response: CaptureResponse = {
                    success: false,
                    error: 'Capture failed'
                };
                socket.emit('captureComplete', response);
            }
        });
    });
    
    socket.on('getStreamStatus', () => {
        const status: StreamStatus = {
            active: streamingCamera !== null,
            clients: streamClients.length
        };
        socket.emit('streamStatus', status);
    });
    
    socket.on('disconnect', () => {
        console.log('✗ Control client disconnected:', socket.id);
    });
});

// API endpoint to list captures
app.get('/api/captures', (_req: Request, res: Response) => {
    fs.readdir(capturesDir, (err, files) => {
        if (err) {
            return res.status(500).json({ error: 'Failed to read captures' });
        }
        
        const captures: CaptureInfo[] = files
            .filter(f => f.endsWith('.jpg'))
            .map(f => ({
                filename: f,
                path: `/captures/${f}`,
                timestamp: fs.statSync(path.join(capturesDir, f)).mtime.getTime()
            }))
            .sort((a, b) => b.timestamp - a.timestamp);
        
        return res.json(captures);
    });
});

// Cleanup on exit
process.on('SIGINT', () => {
    console.log('\n🛑 Shutting down...');
    stopCamera();
    process.exit(0);
});

server.listen(PORT, '0.0.0.0', () => {
    console.log('==========================================');
    console.log(`🎥 Pi Camera Server Running`);
    console.log(`📡 http://<your-pi-ip>:${PORT}`);
    console.log(`📹 Stream: http://<your-pi-ip>:${PORT}/stream.mjpg`);
    console.log('==========================================');
});

