import { Response } from 'express';

export interface StreamClient {
    res: Response;
    id: number;
}

export interface CaptureInfo {
    filename: string;
    path: string;
    timestamp: number;
}

export interface CaptureResponse {
    success: boolean;
    filename?: string;
    path?: string;
    timestamp?: number;
    error?: string;
}

