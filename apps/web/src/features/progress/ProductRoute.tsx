import { lazy, useEffect } from "react";
import { useLocation, useParams } from "react-router-dom";
import { Loading } from "../../app/states";
import { useSites } from "../../components/AppBar";

const StandaloneProducts = lazy(() => import("./ProductPage"));

/** Preserve saved links to product panels without forwarding arbitrary query parameters. */
export function productDestination(workspace: string, id: string | undefined, search: string, hash = ""): string {
  const target = new URL(workspace);
  if (id && !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return target.href;
  if (id) {
    target.pathname += "/" + id;
    const params = new URLSearchParams(search);
    for (const key of ["panel", "release", "stage", "entry", "source"]) {
      const value = params.get(key);
      if (value && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) target.searchParams.set(key, value);
    }
  }
  if (/^#[a-zA-Z0-9_.~-]{1,128}$/.test(hash)) target.hash = hash;
  return target.href;
}

export default function ProductRoute() {
  const sites = useSites();
  const { id } = useParams();
  const { search, hash } = useLocation();
  const workspace = sites.data?.productWorkspace;
  useEffect(() => {
    if (workspace) window.location.replace(productDestination(workspace, id, search, hash));
  }, [workspace, id, search, hash]);
  return sites.isPending || workspace ? <Loading /> : <StandaloneProducts />;
}
