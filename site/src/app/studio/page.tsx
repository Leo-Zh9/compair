import { ReviewEntry } from "@/components/studio/ReviewEntry";
import { pageMetadata } from "@/lib/discovery";

export const metadata = pageMetadata("studio");

export default function StudioPage() {
  return <ReviewEntry />;
}
