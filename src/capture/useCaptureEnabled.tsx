import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

let probe: Promise<boolean> | null = null;

/** Asks the server once per page load whether MN-04 capture is on. A 404 (flag off) or any error means "off". */
function captureIsOn(): Promise<boolean> {
  if (!probe) {
    probe = fetch('/api/capture/config', { credentials: 'include' })
      .then(r => r.ok)
      .catch(() => false);
  }
  return probe;
}

/** The only entry point to the capture flow. Renders nothing unless the server says the feature is on. */
export function CaptureNavLink({ active }: { active: boolean }) {
  const { user } = useAuth();
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!user) { setOn(false); return; }
    let alive = true;
    void captureIsOn().then(v => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, [user]);
  if (!user || !on) return null;
  return <Link to="/capture" className={`appbar__link${active ? ' appbar__link--active' : ''}`}>Photo guide</Link>;
}

/** The /capture route: nothing at all when the feature is off, so it looks like any other unknown path. */
export function CaptureRouteGate({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    void captureIsOn().then(v => { if (alive) setOn(v); });
    return () => { alive = false; };
  }, [user]);
  if (loading) return null;
  if (!user) return null;
  return on ? children : null;
}
