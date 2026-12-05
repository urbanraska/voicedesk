import { cookies } from "next/headers";
export const COOKIE = "vd_token";
export const API_URL = () => (process.env.API_URL ?? "http://localhost:4000").replace(/\/$/, "");
export async function token() { return (await cookies()).get(COOKIE)?.value; }
