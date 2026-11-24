import SuryaBrandMark, { companyName } from '../../components/SuryaBrandMark';
import { Alert, Box, Button,Paper, Stack, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { useAuthStore } from '../../stores/authStore';
import { palette } from '../../theme';

export default function Login() {
  const login = useAuthStore((s) => s.login);
  const [usr, setUsr] = useState('');
  const [pwd, setPwd] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try { await login(usr, pwd); } catch (err) { setError(err.message || 'Sign in failed'); } finally { setBusy(false); }
  };

  const fillQuick = (u, p) => {
    setUsr(u);
    setPwd(p);
    setError('');
  };

  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', bgcolor: palette.ink, p: 2 }}>
      <Paper component="form" onSubmit={submit} sx={{ p: 4, width: 420, maxWidth: '100%' }}>
        <Stack direction="row" alignItems="center" gap={1.25} sx={{ mb: 0.75 }}>
          <SuryaBrandMark size={42} />
          <Typography component="h1" variant="h5" sx={{ fontWeight: 700 }}>{companyName}</Typography>
        </Stack>
        <Typography color="text.secondary" sx={{ mb: 2.5, fontSize: 14 }}>Sign in to manage production and sales.</Typography>

        <Stack spacing={2}>
          {error && <Alert severity="error">{error}</Alert>}
          <TextField
            label="Email or username"
            value={usr}
            onChange={(e) => setUsr(e.target.value)}
            autoFocus
            autoComplete="username"
            placeholder="e.g. surya@surya.com"
          />
          <TextField
            label="Password"
            type="password"
            value={pwd}
            onChange={(e) => setPwd(e.target.value)}
            autoComplete="current-password"
          />
          <Button type="submit" variant="contained" size="large" disabled={busy || !usr || !pwd}>
            {busy ? 'Signing in...' : 'Sign in'}
          </Button>
        </Stack>
      </Paper>
    </Box>
  );
}
