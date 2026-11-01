import { notFound } from "next/navigation";
import "@/components/operator/operator-workspace.css";

// Fail closed until the operator-only server authorization contract is implemented and tested.
// This route must not render administrative data based on client state or a preview flag.
export const dynamic = "force-dynamic";
export default function OperatorPage(): never {
  notFound();
}
