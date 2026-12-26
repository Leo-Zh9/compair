import type { MetadataRoute } from "next";
import { publicPages } from "@/lib/discovery";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  return publicPages.map(url => ({ url }));
}
