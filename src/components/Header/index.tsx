import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { ArrowLeftIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface HeaderProps {
  title: string;
  description: string;
  isMainTitle?: boolean;
  titleClassName?: string;
  descriptionClassName?: string;
  rightSlot?: React.ReactNode | null;
  showBorder?: boolean;
  className?: string;
  allowBackButton?: boolean;
  pageTitle?: boolean;
}

export const Header = ({
  title,
  description,
  isMainTitle = false,
  titleClassName,
  descriptionClassName,
  rightSlot,
  showBorder = false,
  className,
  allowBackButton = false,
  pageTitle = false,
}: HeaderProps) => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const Heading = pageTitle ? "h1" : isMainTitle ? "h2" : "h3";

  return (
    <div className={cn(
      "flex min-w-0 flex-wrap items-center justify-between gap-3",
      !pageTitle && isMainTitle && (showBorder || !rightSlot) && "border-b pb-3",
      className
    )}>
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-3">
        {allowBackButton && (
          <Button size="icon" variant="outline" aria-label={t("Back")} onClick={() => navigate(-1)}>
            <ArrowLeftIcon aria-hidden className="size-4" />
          </Button>
        )}
        <div className="min-w-0 wrap-anywhere">
          <Heading className={cn(
            "font-semibold text-foreground",
            pageTitle && isMainTitle ? "text-[22px] leading-tight tracking-tight lg:text-2xl" :
              isMainTitle ? "text-base" : "text-sm",
            titleClassName
          )}>
            {title}
          </Heading>
          {description && (
            <p className={cn(
              "mt-1 text-muted-foreground",
              pageTitle ? "text-sm leading-5" : "text-[13px] leading-5",
              descriptionClassName
            )}>
              {description}
            </p>
          )}
        </div>
      </div>
      {rightSlot}
    </div>
  );
};
