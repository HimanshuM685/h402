"use client";

import Form from "next/form";
import type { ReactNode } from "react";

export function CatalogFilterForm({ children, view }: { children: ReactNode; view: "merchants" | "endpoints" }) {
  return (
    <Form className="catalog-form" data-view={view} action="/marketplace" onChange={event => {
      if (event.target instanceof HTMLSelectElement) event.currentTarget.requestSubmit();
    }}>
      {children}
    </Form>
  );
}
