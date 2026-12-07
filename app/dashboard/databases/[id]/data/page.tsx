'use client';
import { useEffect } from 'react';
import { useRouter, useParams } from 'next/navigation';

export default function DatabaseDataRedirect() {
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  useEffect(() => { router.replace(`/dashboard/databases/${id}`); }, [id]);
  return null;
}
