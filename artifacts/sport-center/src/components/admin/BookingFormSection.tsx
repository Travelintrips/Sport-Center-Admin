import type { ReactNode } from "react";

type BookingFormSectionProps = {
  id: string;
  step: number;
  title: string;
  description?: string;
  children: ReactNode;
};

/** Presentational only: fields stay mounted and use the existing booking form. */
export function BookingFormSection({ id, step, title, description, children }: BookingFormSectionProps) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="booking-module min-w-0 scroll-mt-24 rounded-2xl border bg-card p-4 text-card-foreground shadow-sm sm:p-6"
    >
      <div className="mb-5 flex items-start gap-3">
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-orange-50 text-sm font-bold text-orange-700 dark:bg-orange-950 dark:text-orange-300">
          {step}
        </span>
        <div className="min-w-0 pt-1">
          <h2 id={`${id}-title`} className="text-base font-semibold leading-6 sm:text-lg">{title}</h2>
          {description && <p className="mt-1 text-sm leading-5 text-muted-foreground">{description}</p>}
        </div>
      </div>
      <div className="min-w-0 space-y-5">{children}</div>
    </section>
  );
}
