import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const TELEGRAM_API_BASE_URL = 'https://api.telegram.org';
const TELEGRAM_REQUEST_TIMEOUT_MS = 10_000;

export class TelegramConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TelegramConfigError';
  }
}

interface TelegramApiResponse {
  ok?: boolean;
  description?: string;
}

@Injectable()
export class TelegramProvider {
  constructor(private readonly configService: ConfigService) {}

  async sendMessage(chatId: string, text: string): Promise<void> {
    const token = this.configService.get<string>('TELEGRAM_BOT_TOKEN')?.trim();
    if (!token) {
      throw new TelegramConfigError('TELEGRAM_BOT_TOKEN is not configured');
    }

    const normalizedChatId = chatId.trim();
    if (!normalizedChatId) {
      throw new Error('Telegram chat ID is missing');
    }

    const url = `${TELEGRAM_API_BASE_URL}/bot${token}/sendMessage`;

    let response: Response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chat_id: normalizedChatId,
          text,
        }),
        signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Telegram request failed: ${this.redactToken(message, token)}`,
      );
    }

    let payload: TelegramApiResponse | undefined;
    try {
      payload = (await response.json()) as TelegramApiResponse;
    } catch {
      payload = undefined;
    }

    if (!response.ok) {
      const description = payload?.description
        ? `: ${this.redactToken(payload.description, token)}`
        : '';
      throw new Error(
        `Telegram API error (HTTP ${response.status})${description}`,
      );
    }

    if (!payload?.ok) {
      const description = payload?.description
        ? `: ${this.redactToken(payload.description, token)}`
        : '';
      throw new Error(`Telegram API returned ok=false${description}`);
    }
  }

  private redactToken(message: string, token: string): string {
    return token.length > 0 ? message.split(token).join('[REDACTED]') : message;
  }
}
