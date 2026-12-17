import { AppWindow, Camera, Layers, PanelsTopLeft, Palette } from "lucide-react";

export const tabs = [
  ["appearance", "Appearance", Palette],
  ["overlay", "Overlay", Layers],
  ["capture", "Capture", Camera],
  ["layout", "Layout", PanelsTopLeft],
  ["application", "Application", AppWindow],
] as const;
