/* eslint-disable @next/next/no-img-element -- Bungie's CDN serves icons at size, so next/image's optimizer would only add a hop. */
import type { ComponentProps } from "react";
import { BUNGIE_IMAGE_BASE } from "@/lib/bungie/constants";

/**
 * An icon from bungie.net as a plain `<img>`, square at `size` px, loaded lazily and
 * decoded off the main thread. `path` is the manifest's path (`/common/destiny2_content/…`).
 */
export function BungieImg({
  path,
  size,
  alt = "",
  ...rest
}: Omit<ComponentProps<"img">, "src" | "width" | "height" | "loading" | "decoding"> & {
  path: string;
  size: number;
}) {
  return (
    <img
      src={`${BUNGIE_IMAGE_BASE}${path}`}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      {...rest}
    />
  );
}
