import { flagOn } from "@/lib/feature-flags-server";
import { getAuthUser } from "@/lib/supabase/server";
import AccountMenu from "./AccountMenu";
import LocaleSwitcher from "./LocaleSwitcher";

export default async function HeaderControls() {
  const user = await getAuthUser();
  const friends = user ? await flagOn("friends") : false;

  return (
    <>
      <LocaleSwitcher />
      {user && <AccountMenu friends={friends} />}
    </>
  );
}
