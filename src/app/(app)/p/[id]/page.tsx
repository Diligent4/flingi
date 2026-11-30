import { notFound } from "next/navigation";
import { PostCard } from "@/components/feed/post-card";
import { requireUser } from "@/server/session";
import { getPost, person } from "@/server/feed";

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const post = await getPost(user.id, id, { includeHidden: user.role === "ADMIN" });
  if (!post) notFound();
  return <PostCard post={post} viewer={person(user)} defaultOpen />;
}
