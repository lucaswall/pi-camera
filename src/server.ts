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
const MAX_FRAME_BUFFER_SIZE = 10 * 1024 * 1024; // 10MB limit
const CAMERA_STARTUP_TIMEOUT = 5000; // 5 seconds

app.use(express.static(path.join(__dirname, '..', 'public')));

const capturesDir = path.join(__dirname, '..', 'captures');
try {
    if (!fs.existsSync(capturesDir)) {
        fs.mkdirSync(capturesDir, { recursive: true });
    }
    // Verify directory is writable
    fs.accessSync(capturesDir, fs.constants.W_OK);
} catch (err) {
    console.error('❌ Failed to create or access captures directory:', err);
    process.exit(1);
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
let isStartingCamera = false; // Prevent race conditions

/**
 * Remove a client from the stream clients list
 */
function removeClient(clientId: number): void {
    streamClients = streamClients.filter(c => {
        if (c.id === clientId) {
            // Try to end the response if still open
            try {
                if (!c.res.headersSent && !c.res.destroyed) {
                    c.res.end();
                }
            } catch (err) {
                // Ignore errors when cleaning up
            }
            return false;
        }
        return true;
    });
}

/**
 * Clean up disconnected clients from the list
 */
function cleanupDisconnectedClients(): void {
    streamClients = streamClients.filter(client => {
        try {
            // Check if response is still writable
            if (client.res.destroyed || client.res.closed) {
                return false;
            }
            return true;
        } catch {
            return false;
        }
    });
}

/**
 * Notify all stream clients of an error
 */
function notifyStreamClientsError(message: string): void {
    streamClients.forEach(client => {
        try {
            if (!client.res.headersSent && !client.res.destroyed) {
                client.res.writeHead(500, { 'Content-Type': 'text/plain' });
                client.res.end(`Stream error: ${message}`);
            }
        } catch (err) {
            console.error('Error notifying client:', err);
        }
    });
    streamClients = [];
}

// MJPEG stream endpoint
app.get('/stream.mjpg', (req: Request, res: Response) => {
    console.log('📹 New stream client connected');
    
    // Clean up any disconnected clients first
    cleanupDisconnectedClients();
    
    try {
        res.writeHead(200, {
            'Content-Type': 'multipart/x-mixed-replace; boundary=--FRAME',
            'Cache-Control': 'no-cache, no-store, must-revalidate',
            'Pragma': 'no-cache',
            'Expires': '0',
            'Connection': 'close'
        });
    } catch (err) {
        console.error('Error setting response headers:', err);
        return;
    }

    const client: StreamClient = { res, id: Date.now() };
    streamClients.push(client);

    // Start camera if not already running
    if (!streamingCamera && !isStartingCamera) {
        startCamera();
    }

    req.on('close', () => {
        console.log('📹 Stream client disconnected');
        removeClient(client.id);
        
        // Stop camera if no clients
        if (streamClients.length === 0 && streamingCamera) {
            stopCamera();
        }
    });

    req.on('error', (err: Error) => {
        console.error('Request error:', err);
        removeClient(client.id);
    });

    res.on('error', (err: Error) => {
        console.error('Response error:', err);
        removeClient(client.id);
    });
});

function startCamera(): void {
    if (isStartingCamera || streamingCamera) {
        return; // Already starting or running
    }

    isStartingCamera = true;
    console.log('🎥 Starting camera process...');
    
    try {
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
            stdio: ['ignore', 'pipe', 'pipe'] // Capture stderr for error messages
        });

        if (!streamingCamera.stdout) {
            throw new Error('Camera process stdout is null');
        }

        let frameBuffer = Buffer.alloc(0);
        let startupTimeout: NodeJS.Timeout | null = null;
        let hasReceivedData = false;

        // Set timeout for camera startup
        startupTimeout = setTimeout(() => {
            if (!hasReceivedData && streamingCamera) {
                console.error('❌ Camera startup timeout - no data received');
                notifyStreamClientsError('Camera failed to start');
                stopCamera();
            }
        }, CAMERA_STARTUP_TIMEOUT);

        streamingCamera.stdout.on('data', (chunk: Buffer) => {
            if (!hasReceivedData) {
                hasReceivedData = true;
                if (startupTimeout) {
                    clearTimeout(startupTimeout);
                    startupTimeout = null;
                }
                console.log('✓ Camera stream started');
            }

            // Prevent buffer from growing too large
            if (frameBuffer.length + chunk.length > MAX_FRAME_BUFFER_SIZE) {
                console.warn('⚠️ Frame buffer too large, resetting...');
                frameBuffer = Buffer.alloc(0);
            }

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
                cleanupDisconnectedClients();
                streamClients.forEach(client => {
                    try {
                        if (!client.res.destroyed && !client.res.closed) {
                            client.res.write(boundary);
                            client.res.write(frame);
                            client.res.write(endMarker);
                        }
                    } catch (err) {
                        const error = err as Error;
                        console.error('Error writing to client:', error.message);
                        // Remove failed client
                        removeClient(client.id);
                    }
                });
                
                startIdx = jpegEnd + 2;
            }
            
            // Keep unprocessed data
            if (startIdx > 0) {
                frameBuffer = frameBuffer.slice(startIdx);
            }
        });

        // Capture stderr for error messages
        streamingCamera.stderr?.on('data', (data: Buffer) => {
            const errorMsg = data.toString();
            if (errorMsg.trim()) {
                console.error('🎥 Camera stderr:', errorMsg);
            }
        });

        streamingCamera.on('close', (code: number | null) => {
            if (startupTimeout) {
                clearTimeout(startupTimeout);
            }
            console.log(`🎥 Camera process exited with code ${code}`);
            isStartingCamera = false;
            streamingCamera = null;
            
            // Notify clients if camera stopped unexpectedly
            if (code !== 0 && code !== null) {
                notifyStreamClientsError(`Camera process exited with code ${code}`);
            }
        });

        streamingCamera.on('error', (err: Error) => {
            if (startupTimeout) {
                clearTimeout(startupTimeout);
            }
            console.error('🎥 Camera process error:', err);
            isStartingCamera = false;
            streamingCamera = null;
            notifyStreamClientsError(`Camera error: ${err.message}`);
        });

    } catch (err) {
        isStartingCamera = false;
        const error = err as Error;
        console.error('❌ Failed to start camera:', error.message);
        notifyStreamClientsError(`Failed to start camera: ${error.message}`);
    }
}

function stopCamera(): void {
    if (streamingCamera) {
        console.log('🎥 Stopping camera process...');
        try {
            streamingCamera.kill('SIGTERM');
            
            // Force kill if still running after 2 seconds
            setTimeout(() => {
                if (streamingCamera && !streamingCamera.killed) {
                    console.warn('⚠️ Force killing camera process...');
                    streamingCamera.kill('SIGKILL');
                }
            }, 2000);
        } catch (err) {
            console.error('Error stopping camera:', err);
        }
        streamingCamera = null;
    }
    isStartingCamera = false;
}

// Socket.IO for controls
io.on('connection', (socket: Socket) => {
    console.log('✓ Control client connected:', socket.id);
    
    socket.on('capture', () => {
        console.log('📸 Capturing image for', socket.id);
        
        // Check if captures directory is accessible
        try {
            fs.accessSync(capturesDir, fs.constants.W_OK);
        } catch (err) {
            const error = err as Error;
            console.error('❌ Captures directory not writable:', error.message);
            socket.emit('captureComplete', {
                success: false,
                error: 'Captures directory not accessible'
            });
            return;
        }

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `capture_${timestamp}.jpg`;
        const filepath = path.join(capturesDir, filename);
        
        let captureProcess: ChildProcess | null = null;
        let captureTimeout: NodeJS.Timeout | null = null;

        try {
            captureProcess = spawn('rpicam-still', [
                '-o', filepath,
                '--width', '1920',
                '--height', '1080',
                '--timeout', '100',
                '--nopreview'
            ], {
                stdio: ['ignore', 'pipe', 'pipe']
            });

            // Set timeout for capture (15 seconds)
            captureTimeout = setTimeout(() => {
                if (captureProcess && !captureProcess.killed) {
                    console.warn('⚠️ Capture timeout, killing process...');
                    captureProcess.kill('SIGKILL');
                    socket.emit('captureComplete', {
                        success: false,
                        error: 'Capture timeout'
                    });
                }
            }, 15000);

            captureProcess.stderr?.on('data', (data: Buffer) => {
                const errorMsg = data.toString();
                if (errorMsg.trim()) {
                    console.error('📸 Capture stderr:', errorMsg);
                }
            });

            captureProcess.on('error', (err: Error) => {
                if (captureTimeout) {
                    clearTimeout(captureTimeout);
                }
                console.error('❌ Capture process error:', err);
                socket.emit('captureComplete', {
                    success: false,
                    error: `Capture failed: ${err.message}`
                });
            });
            
            captureProcess.on('close', (code: number | null) => {
                if (captureTimeout) {
                    clearTimeout(captureTimeout);
                }

                if (code === 0) {
                    // Verify file was created
                    try {
                        if (fs.existsSync(filepath)) {
                            console.log('✓ Image captured:', filename);
                            const response: CaptureResponse = {
                                success: true,
                                filename: filename,
                                path: `/captures/${filename}`,
                                timestamp: Date.now()
                            };
                            socket.emit('captureComplete', response);
                        } else {
                            throw new Error('File was not created');
                        }
                    } catch (err) {
                        const error = err as Error;
                        console.error('❌ Failed to verify capture file:', error.message);
                        socket.emit('captureComplete', {
                            success: false,
                            error: 'File verification failed'
                        });
                    }
                } else {
                    const errorMsg = `Capture process exited with code ${code}`;
                    console.error('❌', errorMsg);
                    socket.emit('captureComplete', {
                        success: false,
                        error: errorMsg
                    });
                }
            });
        } catch (err) {
            if (captureTimeout) {
                clearTimeout(captureTimeout);
            }
            const error = err as Error;
            console.error('❌ Failed to spawn capture process:', error.message);
            socket.emit('captureComplete', {
                success: false,
                error: `Failed to start capture: ${error.message}`
            });
        }
    });
    
    socket.on('getStreamStatus', () => {
        cleanupDisconnectedClients();
        const status: StreamStatus = {
            active: streamingCamera !== null,
            clients: streamClients.length
        };
        socket.emit('streamStatus', status);
    });
    
    socket.on('disconnect', () => {
        console.log('✗ Control client disconnected:', socket.id);
    });

    socket.on('error', (err: Error) => {
        console.error('Socket error:', err);
    });
});

// API endpoint to list captures
app.get('/api/captures', (_req: Request, res: Response) => {
    fs.readdir(capturesDir, (err, files) => {
        if (err) {
            console.error('Failed to read captures directory:', err);
            return res.status(500).json({ error: 'Failed to read captures' });
        }
        
        const captures: CaptureInfo[] = [];
        
        for (const file of files) {
            if (!file.endsWith('.jpg')) {
                continue;
            }
            
            try {
                const filePath = path.join(capturesDir, file);
                const stats = fs.statSync(filePath);
                
                captures.push({
                    filename: file,
                    path: `/captures/${file}`,
                    timestamp: stats.mtime.getTime()
                });
            } catch (statErr) {
                // Skip files that can't be stat'd (may have been deleted)
                console.warn(`Warning: Could not stat file ${file}:`, statErr);
            }
        }
        
        captures.sort((a, b) => b.timestamp - a.timestamp);
        return res.json(captures);
    });
});

// Graceful shutdown handler
function gracefulShutdown(signal: string): void {
    console.log(`\n🛑 Received ${signal}, shutting down gracefully...`);
    
    stopCamera();
    
    // Close all client connections
    streamClients.forEach(client => {
        try {
            if (!client.res.destroyed) {
                client.res.end();
            }
        } catch (err) {
            // Ignore errors during shutdown
        }
    });
    streamClients = [];
    
    // Close server
    server.close(() => {
        console.log('✓ Server closed');
        process.exit(0);
    });
    
    // Force exit after 10 seconds
    setTimeout(() => {
        console.error('⚠️ Forced shutdown after timeout');
        process.exit(1);
    }, 10000);
}

// Cleanup on exit
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

// Handle uncaught errors
process.on('uncaughtException', (err: Error) => {
    console.error('❌ Uncaught Exception:', err);
    gracefulShutdown('uncaughtException');
});

process.on('unhandledRejection', (reason: unknown) => {
    console.error('❌ Unhandled Rejection:', reason);
    // Don't exit on unhandled rejection, just log it
});

// Start server
server.listen(PORT, '0.0.0.0', () => {
    console.log('==========================================');
    console.log(`🎥 Pi Camera Server Running`);
    console.log(`📡 http://<your-pi-ip>:${PORT}`);
    console.log(`📹 Stream: http://<your-pi-ip>:${PORT}/stream.mjpg`);
    console.log('==========================================');
});

// Handle server errors
server.on('error', (err: Error) => {
    console.error('❌ Server error:', err);
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
        console.error(`Port ${PORT} is already in use`);
        process.exit(1);
    }
});
