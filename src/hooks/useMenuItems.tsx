import { useI18n } from "@/lib/i18n";
import {
  AudioLines, Bot, BrainCircuit, Bug, Keyboard, LayoutDashboard,
  MessageSquareText, MessagesSquare, Power, ScanEye, ScanLine, Settings,
  Volume2, WandSparkles,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";

export const useMenuItems = () => {
  const { t } = useI18n();
  const groups = [
    {
      label: t("Workspace"),
      items: [
        { icon: LayoutDashboard, label: t("Dashboard"), href: "/dashboard" },
        { icon: MessagesSquare, label: t("Chats"), href: "/chats" },
      ],
    },
    {
      label: t("Assistant"),
      items: [
        { icon: Bot, label: t("AI settings"), href: "/dev" },
        { icon: WandSparkles, label: t("System prompts"), href: "/system-prompts" },
        { icon: MessageSquareText, label: t("Responses"), href: "/responses" },
      ],
    },
    {
      label: t("Application"),
      items: [
        { icon: Settings, label: t("Settings"), href: "/settings" },
        { icon: AudioLines, label: t("Audio"), href: "/audio" },
        { icon: ScanLine, label: t("Screenshot"), href: "/screenshot" },
        { icon: Keyboard, label: t("Cursor & Shortcuts"), href: "/shortcuts" },
      ],
    },
  ];
  const modules = [
    { kind: "brain", label: t("Reasoning"), icon: BrainCircuit },
    { kind: "stt", label: t("Speech recognition"), icon: AudioLines },
    { kind: "tts", label: t("Text-to-speech"), icon: Volume2 },
    { kind: "vision", label: t("Vision"), icon: ScanEye },
  ] as const;
  const footerItems = [
    {
      icon: Bug,
      label: t("Report a bug"),
      href: "https://github.com/Clawz1N1N/fluely/issues/new?template=bug-report.yml",
    },
    {
      icon: Power,
      label: t("Quit Fluely"),
      action: () => invoke("exit_app"),
    },
  ];
  return { groups, modules, footerItems };
};
