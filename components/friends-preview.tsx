"use client";
import { useMemo } from "react";
import { createDemoFriendsSource } from "@/lib/social-fixtures";
import { demoProfileUsername } from "@/lib/profile-fixtures";
import { FriendsPage } from "./friends-page";
export function FriendsPreview({
  initialUsername = "",
  scenario = "default",
}: {
  initialUsername?: string;
  scenario?: string;
}) {
  const source = useMemo(
    () =>
      createDemoFriendsSource({
        failActionOnce: scenario === "error-once",
        empty: scenario === "empty",
        delay: scenario === "slow" ? 1500 : 350,
      }),
    [scenario],
  );
  return (
    <FriendsPage
      preview
      username={demoProfileUsername}
      source={source}
      initialUsername={initialUsername}
    />
  );
}
