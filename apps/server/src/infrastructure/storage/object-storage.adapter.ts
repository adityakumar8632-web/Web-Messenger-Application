import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { AppEnv } from '../../config/env.js';

export interface SignedUploadRequest {
  storageKey: string;
  contentLength: number;
  expiresInSeconds: number;
}

export interface ObjectMetadata {
  exists: boolean;
  contentLength: number | null;
}

export interface ObjectStorageAdapter {
  createSignedUploadUrl(input: SignedUploadRequest): Promise<string>;
  createSignedDownloadUrl(storageKey: string, expiresInSeconds: number): Promise<string>;
  headObject(storageKey: string): Promise<ObjectMetadata>;
  deleteObject(storageKey: string): Promise<void>;
}

export function createObjectStorageAdapter(env: AppEnv): ObjectStorageAdapter {
  if (env.STORAGE_PROVIDER === 'memory') {
    const store = new Map<string, number>();
    return {
      createSignedUploadUrl: async ({ storageKey, contentLength }) => {
        store.set(storageKey, contentLength);
        return `https://memory-storage.local/upload/${encodeURIComponent(storageKey)}`;
      },
      createSignedDownloadUrl: async (storageKey) => {
        return `https://memory-storage.local/download/${encodeURIComponent(storageKey)}`;
      },
      headObject: async (storageKey) => {
        const size = store.get(storageKey);
        return size === undefined
          ? { exists: false, contentLength: null }
          : { exists: true, contentLength: size };
      },
      deleteObject: async (storageKey) => {
        store.delete(storageKey);
      },
    };
  }

  const client = new S3Client({
    region: env.S3_REGION,
    endpoint: env.S3_ENDPOINT,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });

  return {
    createSignedUploadUrl: async ({ storageKey, contentLength, expiresInSeconds }) => {
      const command = new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: storageKey,
        ContentLength: contentLength,
        ContentType: 'application/octet-stream',
      });
      return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
    },

    createSignedDownloadUrl: async (storageKey, expiresInSeconds) => {
      const command = new GetObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: storageKey,
        ResponseContentType: 'application/octet-stream',
      });
      return getSignedUrl(client, command, { expiresIn: expiresInSeconds });
    },

    headObject: async (storageKey) => {
      try {
        const res = await client.send(
          new HeadObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: storageKey,
          })
        );
        return {
          exists: true,
          contentLength: res.ContentLength ?? null,
        };
      } catch {
        return { exists: false, contentLength: null };
      }
    },

    deleteObject: async (storageKey) => {
      await client.send(
        new DeleteObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: storageKey,
        })
      );
    },
  };
}
