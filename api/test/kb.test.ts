import { bearer, makeUser, resetDb, setup } from "./helpers";

let t: Awaited<ReturnType<typeof setup>>;
let admin: string;
let agent: string;
beforeAll(async () => (t = await setup()));
beforeEach(async () => {
  await resetDb(t.prisma);
  t.voice.calls = [];
  admin = (await makeUser(t.prisma, t.cfg, "ADMIN")).token;
  agent = (await makeUser(t.prisma, t.cfg, "AGENT")).token;
});
afterAll(() => t.prisma.$disconnect());

describe("knowledge base", () => {
  it("lets an admin upload a document, which is forwarded for ingestion and recorded", async () => {
    const res = await t.http().post("/kb/documents").set(bearer(admin)).attach("file", Buffer.from("Plans and prices"), { filename: "plans.md", contentType: "text/markdown" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: "plans.md", chunks: 3 });
    expect(t.voice.calls[0]).toMatchObject({ kind: "ingest", args: ["plans.md"] });
    expect((await t.http().get("/kb/documents").set(bearer(agent))).body.items).toHaveLength(1);
  });

  it("re-uploading the same name updates the record instead of duplicating it", async () => {
    for (let i = 0; i < 2; i++) await t.http().post("/kb/documents").set(bearer(admin)).attach("file", Buffer.from("x"), { filename: "plans.md" });
    expect(await t.prisma.knowledgeDocument.count()).toBe(1);
  });

  it("forbids agents from changing the knowledge base", async () => {
    expect((await t.http().post("/kb/documents").set(bearer(agent)).attach("file", Buffer.from("x"), { filename: "a.md" })).status).toBe(403);
  });

  it("rejects unsupported file types and missing files", async () => {
    expect((await t.http().post("/kb/documents").set(bearer(admin)).attach("file", Buffer.from("x"), { filename: "a.exe" })).status).toBe(400);
    expect((await t.http().post("/kb/documents").set(bearer(admin))).status).toBe(400);
  });

  it("deletes from both the voice service and the database", async () => {
    const up = await t.http().post("/kb/documents").set(bearer(admin)).attach("file", Buffer.from("x"), { filename: "gone.md" });
    expect((await t.http().delete(`/kb/documents/${up.body.id}`).set(bearer(admin))).status).toBe(204);
    expect(t.voice.calls.at(-1)).toMatchObject({ kind: "delete", args: ["gone.md"] });
    expect(await t.prisma.knowledgeDocument.count()).toBe(0);
    expect((await t.http().delete(`/kb/documents/${up.body.id}`).set(bearer(admin))).status).toBe(404);
  });
});
