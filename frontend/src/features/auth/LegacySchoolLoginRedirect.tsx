import { useEffect } from "react";
import { useParams } from "react-router-dom";

import { FullPageSpinner } from "@/components/ui/Spinner";
import { goTo, leaveToWebsite, schoolPath } from "@/lib/schoolSlug";

/** `/login/<slug>` was the school sign-in address before schools had their own: send it to `/<slug>/login`.
 * A bare `/login` (no school) isn't a sign-in page any more: it goes back to the public website. */
export function LegacySchoolLoginRedirect() {
  const { slug } = useParams<{ slug: string }>();
  useEffect(() => {
    if (slug) goTo(schoolPath(slug, "/login"), { replace: true });
    else leaveToWebsite();
  }, [slug]);
  return <FullPageSpinner />;
}
