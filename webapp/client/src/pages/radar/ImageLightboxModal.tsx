import React, { useCallback, useEffect, useState } from 'react';
import { getDataloom } from '@lark-apaas/client-toolkit/dataloom';
import { logger } from '@lark-apaas/client-toolkit/logger';
import { getDefaultBucketId } from '@lark-apaas/client-toolkit/tools/storage';
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { RadarImageRef } from '@shared/api.interface';

interface ImageLightboxModalProps {
  images: RadarImageRef[];
  initialIndex: number;
  onClose: () => void;
}

const SIGNED_URL_TTL_MS = 9 * 60 * 1000;
const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

function isInLarkClient(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Lark|Feishu/i.test(navigator.userAgent);
}

function toLingxiUrl(url: string): string {
  return url || '';
}

function shouldOpenBlank(rawUrl: string): boolean {
  return !rawUrl.startsWith('https://applink.feishu.cn/') || !isInLarkClient();
}

async function resolveImageUrl(img: RadarImageRef): Promise<string> {
  const cacheKey: string = img.path || img.key || img.downloadUrl || '';
  if (cacheKey) {
    const cached = signedUrlCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.url;
    }
  }

  let bucketId: string | undefined;
  let storageApi:
    | ReturnType<Awaited<ReturnType<typeof getDataloom>>['storage']['from']>
    | null = null;

  if (img.path) {
    try {
      const dataloom = await getDataloom();
      bucketId = getDefaultBucketId();
      if (bucketId) {
        storageApi = dataloom.storage.from(bucketId);
        const signedRes = await storageApi.createSignedUrl(img.path, 600);
        if (signedRes.error === null && signedRes.data?.signedUrl) {
          const url: string = signedRes.data.signedUrl;
          if (cacheKey) {
            signedUrlCache.set(cacheKey, {
              url,
              expiresAt: Date.now() + SIGNED_URL_TTL_MS,
            });
          }
          return url;
        }
      }
    } catch (err) {
      logger.warn('获取图片临时签名失败，尝试回退下载链接', err);
    }
  }

  if (img.downloadUrl) {
    return img.downloadUrl;
  }

  if (storageApi && img.path) {
    const fallbackUrl: string = storageApi.generateDownloadUrlFromFilePath(img.path);
    if (fallbackUrl) return fallbackUrl;
  }

  throw new Error('暂无法加载该图片，请检查存储权限或稍后重试');
}

export default function ImageLightboxModal({
  images,
  initialIndex,
  onClose,
}: ImageLightboxModalProps) {
  const safeInitial: number =
    images.length > 0
      ? Math.min(Math.max(0, initialIndex), images.length - 1)
      : 0;
  const [currentIndex, setCurrentIndex] = useState<number>(safeInitial);
  const [resolvedUrl, setResolvedUrl] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [zoomed, setZoomed] = useState<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState<number>(0);

  const currentImg: RadarImageRef | undefined = images[currentIndex];
  const hasPrev: boolean = currentIndex > 0;
  const hasNext: boolean = currentIndex < images.length - 1;

  const goPrev = useCallback(() => {
    setZoomed(false);
    setCurrentIndex((idx: number) => (idx > 0 ? idx - 1 : idx));
  }, []);

  const goNext = useCallback(() => {
    setZoomed(false);
    setCurrentIndex((idx: number) =>
      idx < images.length - 1 ? idx + 1 : idx,
    );
  }, [images.length]);

  useEffect(() => {
    setCurrentIndex(safeInitial);
    setZoomed(false);
  }, [safeInitial, images]);

  useEffect(() => {
    if (!currentImg) return undefined;
    let cancelled: boolean = false;
    setLoading(true);
    setErrorMsg('');
    setResolvedUrl('');

    resolveImageUrl(currentImg)
      .then((url: string) => {
        if (!cancelled) {
          setResolvedUrl(url);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          logger.error('加载关联图片失败', err);
          setErrorMsg(
            err instanceof Error ? err.message : '图片加载失败，请重试',
          );
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [currentImg, reloadNonce]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft') {
        goPrev();
      } else if (e.key === 'ArrowRight') {
        goNext();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, goPrev, goNext]);

  if (!currentImg) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="关联图片预览"
      className="fixed inset-0 z-50 flex flex-col items-center justify-between p-3 sm:p-5"
    >
      <button
        type="button"
        aria-label="关闭图片预览遮罩"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-black/80 backdrop-blur-[2px]"
      />

      {/* Top Toolbar */}
      <div className="relative z-10 flex w-full max-w-5xl items-center justify-between gap-3 rounded-lg bg-[#0F172A]/85 px-3.5 py-2 text-xs text-white">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="shrink-0 rounded bg-white/15 px-2 py-0.5 font-medium tabular-nums">
            {currentIndex + 1} / {images.length}
          </span>
          <span className="truncate text-[#E2E8F0]">
            {currentImg.label || `${currentImg.time} ${currentImg.sender}`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {resolvedUrl ? (
            <>
              <button
                type="button"
                aria-label={zoomed ? '适应窗口' : '放大查看'}
                onClick={() => setZoomed((z: boolean) => !z)}
                className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 text-[#E2E8F0] transition hover:bg-white/10 hover:text-white"
              >
                {zoomed ? (
                  <ZoomOut className="h-3.5 w-3.5" />
                ) : (
                  <ZoomIn className="h-3.5 w-3.5" />
                )}
                <span className="hidden sm:inline">
                  {zoomed ? '适应' : '放大'}
                </span>
              </button>
              <a
                href={resolvedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded px-2 py-1 text-[#E2E8F0] transition hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">新窗口</span>
              </a>
            </>
          ) : null}

          {currentImg.messageUrl ? (
            <a
              href={toLingxiUrl(currentImg.messageUrl)}
              target={shouldOpenBlank(currentImg.messageUrl) ? '_blank' : undefined}
              rel={
                shouldOpenBlank(currentImg.messageUrl)
                  ? 'noopener noreferrer'
                  : undefined
              }
              className="rounded border border-white/25 px-2 py-1 text-[#93C5FD] transition hover:bg-white/10"
            >
              去灵犀原消息
            </a>
          ) : null}

          <button
            type="button"
            aria-label="关闭预览"
            onClick={onClose}
            className="inline-flex cursor-pointer items-center justify-center rounded p-1 text-[#E2E8F0] transition hover:bg-white/15 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Main Image Stage */}
      <div className="relative z-10 flex min-h-0 w-full flex-1 items-center justify-center overflow-auto py-3">
        {images.length > 1 ? (
          <button
            type="button"
            aria-label="上一张"
            onClick={goPrev}
            disabled={!hasPrev}
            className="absolute left-1 z-20 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-black/50 text-white transition hover:bg-black/75 disabled:pointer-events-none disabled:opacity-25 sm:left-4"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 rounded-lg bg-[#0F172A]/80 px-4 py-3 text-xs text-[#E2E8F0]">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>正在加载图片...</span>
          </div>
        ) : errorMsg ? (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-white/15 bg-[#0F172A]/90 px-5 py-4 text-center text-xs text-[#FCA5A5]">
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={() => setReloadNonce((n: number) => n + 1)}
              className="cursor-pointer rounded bg-[#2563EB] px-3 py-1 font-medium text-white hover:bg-[#1D4ED8]"
            >
              重试
            </button>
          </div>
        ) : (
          <button
            type="button"
            aria-label={zoomed ? '切换为适应窗口大小' : '点击放大图片'}
            onClick={() => setZoomed((z: boolean) => !z)}
            className={`cursor-zoom-in border-0 bg-transparent p-0 ${
              zoomed ? 'cursor-zoom-out' : 'cursor-zoom-in'
            }`}
          >
            <img
              src={resolvedUrl}
              alt={
                currentImg.label ||
                `关联图片 ${currentIndex + 1} (${currentImg.time || ''})`
              }
              className={
                zoomed
                  ? 'max-w-none rounded shadow-2xl'
                  : 'max-h-[76vh] max-w-[90vw] rounded object-contain shadow-2xl'
              }
            />
          </button>
        )}

        {images.length > 1 ? (
          <button
            type="button"
            aria-label="下一张"
            onClick={goNext}
            disabled={!hasNext}
            className="absolute right-1 z-20 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-black/50 text-white transition hover:bg-black/75 disabled:pointer-events-none disabled:opacity-25 sm:right-4"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        ) : null}
      </div>

      {/* Multi-image Strip */}
      {images.length > 1 ? (
        <div className="relative z-10 flex max-w-full items-center gap-1.5 overflow-x-auto rounded-lg bg-[#0F172A]/85 px-2.5 py-1.5">
          {images.map((img: RadarImageRef, idx: number) => {
            const active: boolean = idx === currentIndex;
            return (
              <button
                key={`${img.key}-${idx}`}
                type="button"
                onClick={() => {
                  setZoomed(false);
                  setCurrentIndex(idx);
                }}
                className={`cursor-pointer whitespace-nowrap rounded px-2.5 py-1 text-xs transition ${
                  active
                    ? 'bg-[#2563EB] font-medium text-white'
                    : 'bg-white/10 text-[#CBD5E1] hover:bg-white/20 hover:text-white'
                }`}
              >
                图片 {idx + 1}
                {img.time ? ` · ${img.time.slice(-5)}` : ''}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="h-1" />
      )}
    </div>
  );
}
