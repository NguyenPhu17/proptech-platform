import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export const PRESIGNED_URL_EXPIRES_IN_SECONDS = 300;
const MINIO_DEFAULT_REGION = 'us-east-1';

export interface MinioObjectMetadata {
  contentType?: string;
  contentLength?: number;
  eTag?: string;
}

interface S3ServiceError {
  name?: string;
  Code?: string;
  $metadata?: {
    httpStatusCode?: number;
  };
}

@Injectable()
export class MinioService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MinioService.name);
  private readonly internalClient: S3Client;
  private readonly presignClient: S3Client;
  private readonly bucket: string;
  private bucketReady = false;

  constructor(private readonly configService: ConfigService) {
    const endpoint = this.configService.getOrThrow<string>('MINIO_ENDPOINT');
    const port = this.configService.getOrThrow<number>('MINIO_PORT');
    const useSsl = this.configService.getOrThrow<boolean>('MINIO_USE_SSL');
    const accessKey = this.configService.getOrThrow<string>('MINIO_ACCESS_KEY');
    const secretKey = this.configService.getOrThrow<string>('MINIO_SECRET_KEY');
    const publicUrl = this.configService
      .get<string>('MINIO_PUBLIC_URL')
      ?.trim();

    this.bucket = this.configService.getOrThrow<string>('MINIO_BUCKET');

    const protocol = useSsl ? 'https' : 'http';
    const internalEndpoint = `${protocol}://${endpoint}:${port}`;
    const presignEndpoint =
      publicUrl && publicUrl.length > 0
        ? publicUrl.replace(/\/+$/, '')
        : internalEndpoint;

    const sharedOptions = {
      region: MINIO_DEFAULT_REGION,
      forcePathStyle: true,
      requestChecksumCalculation: 'WHEN_REQUIRED' as const,
      responseChecksumValidation: 'WHEN_REQUIRED' as const,
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
    };

    this.internalClient = new S3Client({
      ...sharedOptions,
      endpoint: internalEndpoint,
    });

    this.presignClient =
      presignEndpoint === internalEndpoint
        ? this.internalClient
        : new S3Client({
            ...sharedOptions,
            endpoint: presignEndpoint,
          });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureBucketExists();
    } catch (error: unknown) {
      this.logger.warn({
        action: 'minio.ensure_bucket',
        bucket: this.bucket,
        status: 'FAILURE',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  onModuleDestroy(): void {
    this.internalClient.destroy();
    if (this.presignClient !== this.internalClient) {
      this.presignClient.destroy();
    }
  }

  getBucket(): string {
    return this.bucket;
  }

  async ensureBucketExists(): Promise<void> {
    if (this.bucketReady) {
      return;
    }

    try {
      await this.internalClient.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
      );
      this.bucketReady = true;
      return;
    } catch (error: unknown) {
      if (!this.isNotFoundError(error)) {
        throw error;
      }
    }

    try {
      await this.internalClient.send(
        new CreateBucketCommand({ Bucket: this.bucket }),
      );
      this.bucketReady = true;
      this.logger.log({
        action: 'minio.bucket_created',
        bucket: this.bucket,
        status: 'SUCCESS',
      });
    } catch (error: unknown) {
      if (this.isBucketAlreadyExistsError(error)) {
        this.bucketReady = true;
        return;
      }
      throw error;
    }
  }

  async headObject(objectKey: string): Promise<MinioObjectMetadata | null> {
    await this.ensureBucketExists();

    try {
      const response = await this.internalClient.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );

      return {
        contentType: response.ContentType,
        contentLength: response.ContentLength,
        eTag: response.ETag,
      };
    } catch (error: unknown) {
      if (this.isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  async presignPutObject(
    objectKey: string,
    contentType: string,
    expiresIn: number = PRESIGNED_URL_EXPIRES_IN_SECONDS,
  ): Promise<string> {
    await this.ensureBucketExists();

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ContentType: contentType,
    });

    return getSignedUrl(this.presignClient, command, { expiresIn });
  }

  async presignGetObject(
    objectKey: string,
    expiresIn: number = PRESIGNED_URL_EXPIRES_IN_SECONDS,
  ): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
    });

    return getSignedUrl(this.presignClient, command, { expiresIn });
  }

  async deleteObject(objectKey: string): Promise<void> {
    await this.ensureBucketExists();

    await this.internalClient.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
  }

  private isNotFoundError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }

    const s3Error = error as S3ServiceError;
    const statusCode = s3Error.$metadata?.httpStatusCode;
    return (
      statusCode === 404 ||
      s3Error.name === 'NotFound' ||
      s3Error.name === 'NoSuchBucket' ||
      s3Error.name === 'NoSuchKey' ||
      s3Error.Code === 'NotFound' ||
      s3Error.Code === 'NoSuchBucket' ||
      s3Error.Code === 'NoSuchKey'
    );
  }

  private isBucketAlreadyExistsError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
      return false;
    }

    const s3Error = error as S3ServiceError;
    return (
      s3Error.name === 'BucketAlreadyOwnedByYou' ||
      s3Error.name === 'BucketAlreadyExists' ||
      s3Error.Code === 'BucketAlreadyOwnedByYou' ||
      s3Error.Code === 'BucketAlreadyExists'
    );
  }
}
