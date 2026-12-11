import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { getAccount } from "../../account";
import { ME_TEXT } from "../../strings";
import { Avatar } from "./Avatar";

/** The signed-in account at a glance: initials, name, email. The tile header shows "Me". */
function MeThumbnail(_props: { readonly ctx: ThumbnailContext }) {
  const account = getAccount();
  return (
    <div className="flex min-w-0 items-center gap-3 px-2 pb-2 text-sm">
      <Avatar name={account?.name || account?.email || "?"} />
      <div className="min-w-0">
        <p className="truncate font-medium">{account ? account.name || account.email : ME_TEXT.local}</p>
        {account?.email && account.name && (
          <p className="truncate text-xs text-muted-foreground" title={account.email}>{account.email}</p>
        )}
      </div>
    </div>
  );
}

export default fromReact(MeThumbnail);
