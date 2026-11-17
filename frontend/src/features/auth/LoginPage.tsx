import { AuthCard } from "./components/AuthCard";
import { BrandMark } from "./components/BrandMark";
import { LoginForm } from "./LoginForm";

/** The platform's own sign-in page, used only by platform administrators. It isn't linked from anywhere: the public
 * website opens it when its header bar is clicked on an empty spot five times in a row. School users sign in from their
 * own school's page. */
export function LoginPage() {
  return (
    <AuthCard mark={<BrandMark />} subtitle="NTS School System" title="Platform sign in">
      <LoginForm />
    </AuthCard>
  );
}
