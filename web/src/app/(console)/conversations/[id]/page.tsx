import { ConversationView } from "@/components/conversations";
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <ConversationView id={(await params).id} />;
}
