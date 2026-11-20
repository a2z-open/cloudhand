import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';

export default function LocalLoginButton({ target, children, className = 'plain-button' }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  async function signIn() {
    setPending(true);
    setFailed(false);
    setMessage('Approve the prompt on your Mac to copy the password and open sign-in.');
    try {
      const response = await fetch('/api/connections/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CloudHand-Action': 'open-login' },
        body: JSON.stringify({ target }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setMessage(result.opened
        ? 'If asked to sign in, enter operator and paste the copied password.'
        : 'Sign-in canceled.');
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof TypeError ? 'Could not reach CloudHand Login. Try again.' : error.message);
    } finally {
      setPending(false);
    }
  }

  return <div className="local-login">
    <button className={className} type="button" onClick={signIn} disabled={pending}>
      {pending ? 'Waiting for approval…' : children} <ArrowUpRight size={14} aria-hidden="true" />
    </button>
    {message && <small role={failed ? 'alert' : 'status'}>{message}</small>}
  </div>;
}
