"use client";

import { useEffect } from "react";
import { startMotion } from "@/lib/motion-core";

/** Motion for elements the app already has (see lib/motion-core.ts). Renders nothing. */
export default function Motion() {
  useEffect(() => startMotion({
    alerts: "[data-alert]",
    isError: (el) => el.getAttribute("data-alert") === "error",
    isSuccess: (el) => el.getAttribute("data-alert") === "success",
    popovers: "body > div.z-50.max-h-64",
    menus: "div.fixed.inset-x-0.z-40.overflow-y-auto",
    expands: "[data-expand]",
    glides: [{ group: '[aria-label="Switch mode"]', on: '[aria-pressed="true"]' }],
    magnetic: ".btn-primary",
  }), []);
  return null;
}
