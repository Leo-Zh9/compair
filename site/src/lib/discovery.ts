import type { Metadata } from "next";
import logo from "@/components/logo.json";
import { SITE_NAME, SITE_TITLE, SITE_URL, SOURCE_URL } from "@/lib/site";

const pages = {
  home: {
    url: SITE_URL,
    title: SITE_TITLE,
    description: "Free, open-source CAD revision comparison for STEP, STL and other engineering files. See shape, placement and quantity changes locally in your browser or review revisions in a GitHub pull request.",
  },
  compare: {
    url: new URL("compare/", SITE_URL).href,
    title: "Compare STEP, STL and CAD files online | " + SITE_NAME,
    description: "Compare two CAD, mesh, robot or drawing revisions in your browser. Inspect changed parts and measurements without uploading the files or signing up.",
  },
  studio: {
    url: new URL("studio/", SITE_URL).href,
    title: "3D CAD revision workbench | " + SITE_NAME,
    description: "Inspect changes across a base CAD or mesh model and up to four revisions locally in your browser. Review geometry and placements in 3D.",
  },
  docs: {
    url: new URL("docs/", SITE_URL).href,
    title: "Documentation: compare engineering files | " + SITE_NAME,
    description: "Learn to compare CAD, mesh, robot, drawing, laser cutting, circuit board and chip layout revisions, check coverage and units, export reports and review GitHub pull requests with " + SITE_NAME + ".",
  },
} as const;

export const publicPages = Object.values(pages).map(page => page.url);

export function pageMetadata(route: keyof typeof pages): Metadata {
  const { url, title, description } = pages[route];
  const image = new URL("media/preview.png?v=" + logo.hash, SITE_URL).href;
  return {
    metadataBase: new URL(SITE_URL),
    title,
    description,
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      url,
      siteName: SITE_NAME,
      title,
      description,
      images: [{ url: image, width: 1200, height: 630, alt: SITE_NAME }],
    },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export const softwareData = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  "@id": SITE_URL + "#application",
  name: SITE_NAME,
  url: SITE_URL,
  description: pages.home.description,
  applicationCategory: "EngineeringApplication",
  operatingSystem: "Web browser",
  browserRequirements: "JavaScript and WebGL for 3D viewing",
  isAccessibleForFree: true,
  license: SOURCE_URL + "/blob/main/LICENSE",
  sameAs: SOURCE_URL,
};
