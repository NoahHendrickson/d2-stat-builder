"use client";

import Image from "next/image";
import { BUNGIE_IMAGE_BASE } from "@/lib/bungie/constants";
import { ItemWatermark } from "@/components/armor-thumb";
import { cn } from "@/lib/utils";

/** A Bungie icon, or a muted square when the item has none. */
export function ItemIcon({
  icon,
  watermark,
  className,
  size = 32,
}: {
  icon?: string;
  watermark?: string;
  className?: string;
  size?: 24 | 32 | 40 | 48 | 64;
}) {
  const sizeClass =
    size === 64
      ? "size-16"
      : size === 48
        ? "size-12"
        : size === 40
          ? "size-10"
          : size === 24
            ? "size-6"
            : "size-8";
  return (
    <span
      className={cn(
        "relative inline-block shrink-0 overflow-hidden rounded-none",
        sizeClass,
        className,
      )}
    >
      {icon ? (
        <Image
          src={`${BUNGIE_IMAGE_BASE}${icon}`}
          alt=""
          width={size}
          height={size}
          className="size-full"
          unoptimized
        />
      ) : (
        <span className="bg-muted block size-full" aria-hidden />
      )}
      {watermark && <ItemWatermark watermark={watermark} />}
    </span>
  );
}
