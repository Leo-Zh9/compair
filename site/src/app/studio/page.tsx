import { StudioApp } from "@/components/studio/StudioApp";
import { pageMetadata } from "@/lib/discovery";

export const metadata = pageMetadata("studio");

export default function StudioPage() {
  return <StudioApp />;
}
