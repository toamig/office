import type { ProviderCatalogue } from "@shared/catalogue";
import { useQuery } from "./hooks";

/** Every provider with its state and models, kept fresh when Setup changes (an empty list until the first read). */
export function useCatalogue(): { catalogue: ProviderCatalogue[]; loading: boolean } {
  const query = useQuery("providers.catalogue", undefined, ["setup.changed"]);
  return { catalogue: query.data ?? [], loading: query.data === undefined };
}
