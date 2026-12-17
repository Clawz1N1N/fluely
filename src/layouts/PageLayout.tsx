import { Header } from "@/components/Header";

export const PageLayout = ({
  children,
  title,
  description,
  rightSlot,
  allowBackButton = false,
  isMainTitle = true,
}: {
  children: React.ReactNode;
  title: string;
  description: string;
  rightSlot?: React.ReactNode;
  allowBackButton?: boolean;
  isMainTitle?: boolean;
}) => (
  <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
    <div className="mx-auto w-full max-w-[1120px] px-4 pb-10 sm:px-5 lg:px-8">
      <header className="dashboard-header mb-5 border-b pb-4 pt-5 lg:pt-7">
        <Header
          pageTitle
          isMainTitle={isMainTitle}
          title={title}
          description={description}
          rightSlot={rightSlot}
          allowBackButton={allowBackButton}
        />
      </header>
      <div className="flex min-w-0 flex-col gap-5">{children}</div>
    </div>
  </div>
);
