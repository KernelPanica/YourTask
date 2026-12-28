import { lazy, useEffect } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loading } from "../../app/states";
import { useSites } from "../../components/AppBar";

const StandaloneProducts = lazy(() => import("./ProductPage"));

/** Preserve saved links to product panels without forwarding arbitrary query parameters. */
export function productDestination(workspace: string, id: string | undefined, search: string): string {
  const target = new URL(workspace);
  if (id && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    target.pathname += "/" + id;
    const params = new URLSearchParams(search);
    for (const key of ["panel", "release", "stage", "entry", "source"]) {
      const value = params.get(key);
      if (value && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) target.searchParams.set(key, value);
    }
  }
  return target.href;
}

export default function ProductRoute() {
  const sites = useSites();
  const { id } = useParams();
  const { search } = useLocation();
  const workspace = sites.data?.productWorkspace;
  useEffect(() => {
    if (workspace) window.location.replace(productDestination(workspace, id, search));
  }, [workspace, id, search]);
  return sites.isPending || workspace ? <Loading /> : <StandaloneProducts />;
}
