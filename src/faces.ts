import * as tf from '@tensorflow/tfjs';
import '@tensorflow/tfjs-backend-wasm';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const faceapi = require('@vladmandic/face-api/dist/face-api.node-wasm.js');
import * as canvas from 'canvas';
import fs from 'fs';
import path from 'path';

const { Canvas, Image, ImageData } = canvas;

faceapi.env.monkeyPatch({ Canvas, Image, ImageData } as any);

const MODELS_PATH = path.join(__dirname, '..', 'models');
const FACES_DB_PATH = path.join(__dirname, '..', 'faces.json');
const RECOGNITION_THRESHOLD = 0.5;

interface RegisteredFace {
    name: string;
    descriptor: number[];
    registeredAt: number;
}

interface DetectedFace {
    name: string | null;
    confidence: number;
    box: { x: number; y: number; width: number; height: number };
}

let modelsLoaded = false;
let registeredFaces: RegisteredFace[] = [];
let faceMatcher: any = null;

export async function initFaceRecognition(): Promise<boolean> {
    try {
        console.log('🧠 Initializing TensorFlow.js...');
        await tf.setBackend('wasm');
        await tf.ready();
        console.log(`✓ TensorFlow.js ready (backend: ${tf.getBackend()})`);
        
        console.log('🧠 Loading face recognition models...');
        await faceapi.nets.ssdMobilenetv1.loadFromDisk(MODELS_PATH);
        await faceapi.nets.faceLandmark68Net.loadFromDisk(MODELS_PATH);
        await faceapi.nets.faceRecognitionNet.loadFromDisk(MODELS_PATH);
        
        modelsLoaded = true;
        console.log('✓ Face recognition models loaded');
        
        loadFacesFromDisk();
        
        return true;
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        console.error('❌ Failed to load face recognition models:', message);
        return false;
    }
}

function loadFacesFromDisk(): void {
    try {
        if (fs.existsSync(FACES_DB_PATH)) {
            const data = fs.readFileSync(FACES_DB_PATH, 'utf-8');
            registeredFaces = JSON.parse(data);
            updateFaceMatcher();
            console.log(`✓ Loaded ${registeredFaces.length} registered face(s)`);
        }
    } catch (err) {
        console.error('⚠️ Could not load faces database:', err);
        registeredFaces = [];
    }
}

function saveFacesToDisk(): void {
    try {
        fs.writeFileSync(FACES_DB_PATH, JSON.stringify(registeredFaces, null, 2));
    } catch (err) {
        console.error('⚠️ Could not save faces database:', err);
    }
}

function updateFaceMatcher(): void {
    if (registeredFaces.length === 0) {
        faceMatcher = null;
        return;
    }

    const labeledDescriptors = registeredFaces.map(face => 
        new faceapi.LabeledFaceDescriptors(
            face.name,
            [new Float32Array(face.descriptor)]
        )
    );

    faceMatcher = new faceapi.FaceMatcher(labeledDescriptors, RECOGNITION_THRESHOLD);
}

export async function registerFace(imageBuffer: Buffer, name: string): Promise<{ success: boolean; error?: string }> {
    if (!modelsLoaded) {
        return { success: false, error: 'Face recognition not initialized' };
    }

    if (!name || name.trim().length === 0) {
        return { success: false, error: 'Name is required' };
    }

    try {
        const img = await canvas.loadImage(imageBuffer);
        const detection = await faceapi
            .detectSingleFace(img as any)
            .withFaceLandmarks()
            .withFaceDescriptor();

        if (!detection) {
            return { success: false, error: 'No face detected in image' };
        }

        const existingIndex = registeredFaces.findIndex(f => f.name.toLowerCase() === name.trim().toLowerCase());
        
        const newFace: RegisteredFace = {
            name: name.trim(),
            descriptor: Array.from(detection.descriptor),
            registeredAt: Date.now()
        };

        if (existingIndex >= 0) {
            registeredFaces[existingIndex] = newFace;
            console.log(`✓ Updated face registration for: ${name}`);
        } else {
            registeredFaces.push(newFace);
            console.log(`✓ Registered new face: ${name}`);
        }

        updateFaceMatcher();
        saveFacesToDisk();

        return { success: true };
    } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        console.error('❌ Face registration failed:', message);
        return { success: false, error: message };
    }
}

export async function detectFaces(imageBuffer: Buffer): Promise<DetectedFace[]> {
    if (!modelsLoaded) return [];

    try {
        const img = await canvas.loadImage(imageBuffer);
        const detections = await faceapi
            .detectAllFaces(img as any, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
            .withFaceLandmarks()
            .withFaceDescriptors();

        return detections.map((detection: any) => {
            const box = detection.detection.box;
            let name: string | null = null;
            let confidence = detection.detection.score;

            if (faceMatcher && detection.descriptor) {
                const match = faceMatcher.findBestMatch(detection.descriptor);
                if (match.label !== 'unknown') {
                    name = match.label;
                    confidence = 1 - match.distance;
                }
            }

            return {
                name,
                confidence,
                box: {
                    x: Math.round(box.x),
                    y: Math.round(box.y),
                    width: Math.round(box.width),
                    height: Math.round(box.height)
                }
            };
        });
    } catch (err) {
        return [];
    }
}

export function getRegisteredFaces(): { name: string; registeredAt: number }[] {
    return registeredFaces.map(f => ({ name: f.name, registeredAt: f.registeredAt }));
}

export function deleteFace(name: string): boolean {
    const index = registeredFaces.findIndex(f => f.name.toLowerCase() === name.toLowerCase());
    if (index >= 0) {
        registeredFaces.splice(index, 1);
        updateFaceMatcher();
        saveFacesToDisk();
        console.log(`✓ Deleted face: ${name}`);
        return true;
    }
    return false;
}

export function isReady(): boolean {
    return modelsLoaded;
}
