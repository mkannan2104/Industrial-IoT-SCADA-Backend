import Link from 'next/link';
import { NotFound } from '@/components/ui/states';
import { buttonClasses } from '@/components/ui/button';

export default function NotFoundPage() {
  return (
    <div className="flex min-h-dvh items-center justify-center">
      <NotFound
        title="Page not found"
        description="The page you requested does not exist."
        action={
          <Link href="/" className={buttonClasses('secondary')}>
            Go to live monitoring
          </Link>
        }
      />
    </div>
  );
}
