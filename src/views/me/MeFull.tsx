import { fromReact } from "@chlorofil-os/react";
import type { FullContext } from "@chlorofil-os/core";
import { getAccount } from "../../account";
import type { MeData } from "../../card-types/me";
import { ME_TEXT } from "../../strings";
import { Avatar } from "./Avatar";
import { ConnectedApps } from "./ConnectedApps";

/** An email with a line-break opportunity before the `@`, so a narrow screen wraps it there. */
function emailParts(email: string) {
  const at = email.indexOf("@");
  if (at <= 0) return email;
  return (
    <>
      {email.slice(0, at)}
      <wbr />
      {email.slice(at)}
    </>
  );
}

/**
 * Who is signed in, and the apps connected to the account. Signing out is a session action, not a
 * change to the workspace, so Sign out is this card's toolbar entry (`season.signOut`,
 * src/signOut.ts); Connected apps lists and revokes OAuth grants (src/views/me/ConnectedApps.tsx).
 */
function MeFull({ ctx }: { readonly ctx: FullContext<MeData> }) {
  const account = getAccount();
  return (
    <div className="flex w-full min-w-0 flex-col gap-4 p-4 sm:p-6">
      <div className="flex w-full min-w-0 max-w-xl items-center gap-4 rounded-lg border bg-card p-3 sm:p-4">
        <Avatar name={account?.name || account?.email || "?"} large />
        <div className="min-w-0">
          {account ? (
            <>
              <p className="text-xs text-muted-foreground">{ME_TEXT.signedInAs}</p>
              <p className="break-words text-lg font-semibold">{account.name || account.email}</p>
              {account.email && account.name && (
                <p className="break-words text-sm text-muted-foreground">{emailParts(account.email)}</p>
              )}
            </>
          ) : (
            <>
              <p className="text-lg font-semibold">{ME_TEXT.local}</p>
              <p className="text-sm text-muted-foreground">{ME_TEXT.localBody}</p>
            </>
          )}
        </div>
      </div>
      {account && <p className="max-w-xl text-xs text-muted-foreground">{ME_TEXT.signOutHint}</p>}
      {account && <ConnectedApps notify={ctx.notify} />}
    </div>
  );
}

export default fromReact(MeFull);
