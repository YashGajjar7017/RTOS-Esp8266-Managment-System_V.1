const { PREDEFINED_USERS, sha256, signToken, verifyToken, storeGet, storeSet, sendCors } = require('./_store');

module.exports = async (req, res) => {
  sendCors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const action = String(body.action || 'login').toLowerCase();
  const users = (await storeGet('users', PREDEFINED_USERS)) || [...PREDEFINED_USERS];

  if (action === 'login') {
    const uname = String(body.username || '').trim();
    const pass = String(body.password || '');
    const match = users.find(u => u.username && u.username.toLowerCase() === uname.toLowerCase());
    if (!match) return res.status(401).json({ success: false, message: 'User not found' });
    const passOk = match.passHash ? (match.passHash === sha256(pass)) : (match.password === pass);
    if (!passOk) return res.status(401).json({ success: false, message: 'Invalid credentials' });
    if (match.status === 'disabled') return res.status(403).json({ success: false, message: 'Account disabled by Admin' });

    const allUserData = (await storeGet('userData', {})) || {};
    const savedProfile = allUserData[match.username.toLowerCase()] || {};
    const token = signToken({ username: match.username, role: match.role, iat: Date.now() });
    return res.status(200).json({
      success: true,
      username: match.username,
      role: match.role,
      token,
      savedData: savedProfile
    });
  }

  if (action === 'register') {
    const uname = String(body.username || '').trim();
    const pass = String(body.password || '');
    const role = String(body.role || 'guest_analytics');
    if (uname.length < 2 || pass.length < 4) {
      return res.status(400).json({ success: false, message: 'Username >=2 and password >=4 required' });
    }
    if (users.some(u => u.username.toLowerCase() === uname.toLowerCase())) {
      return res.status(409).json({ success: false, message: 'Username already exists' });
    }
    const newUser = {
      id: users.length + 1,
      username: uname,
      passHash: sha256(pass),
      role,
      status: 'active',
      created: new Date().toISOString().slice(0, 10)
    };
    users.push(newUser);
    const backend = await storeSet('users', users);
    const token = signToken({ username: newUser.username, role: newUser.role, iat: Date.now() });
    return res.status(200).json({ success: true, username: newUser.username, role: newUser.role, token, storageBackend: backend });
  }

  if (action === 'save_data') {
    const authHdr = req.headers.authorization || '';
    const rawTok = body.token || (authHdr.startsWith('Bearer ') ? authHdr.slice(7) : '');
    const claims = verifyToken(rawTok);
    const uname = (claims && claims.username) || String(body.username || '').trim();
    if (!uname) return res.status(401).json({ success: false, message: 'Valid login session required' });

    const allUserData = (await storeGet('userData', {})) || {};
    const key = uname.toLowerCase();
    allUserData[key] = {
      ...(allUserData[key] || {}),
      ...(body.data || {}),
      updatedAt: new Date().toISOString()
    };
    const backend = await storeSet('userData', allUserData);
    return res.status(200).json({ success: true, saved: allUserData[key], storageBackend: backend });
  }

  if (action === 'profile') {
    const uname = String(body.username || '').trim().toLowerCase();
    if (!uname) return res.status(400).json({ success: false, message: 'Missing username' });
    const allUserData = (await storeGet('userData', {})) || {};
    return res.status(200).json({ success: true, savedData: allUserData[uname] || {} });
  }

  if (action === 'otp_issue') {
    const uname = String(body.username || '').trim().toLowerCase();
    const otpHash = String(body.otpHash || '').trim().toLowerCase();
    const role = String(body.role || 'guest_analytics');
    if (!uname || !otpHash) return res.status(400).json({ success: false, message: 'Missing username or otpHash' });
    const otpStore = (await storeGet('otpStore', {})) || {};
    otpStore[uname] = { hash: otpHash, role, expiresAt: Date.now() + 300000 };
    const backend = await storeSet('otpStore', otpStore);
    return res.status(200).json({ success: true, username: uname, expiresAt: otpStore[uname].expiresAt, storageBackend: backend });
  }

  if (action === 'otp_verify') {
    const uname = String(body.username || '').trim().toLowerCase();
    const enteredHash = String(body.otpHash || '').trim().toLowerCase();
    if (!uname || !enteredHash) return res.status(400).json({ success: false, valid: false, message: 'Missing username or otpHash' });
    const otpStore = (await storeGet('otpStore', {})) || {};
    const entry = otpStore[uname];
    if (!entry || Date.now() > Number(entry.expiresAt || 0)) {
      return res.status(200).json({ success: false, valid: false, expired: true });
    }
    const valid = String(entry.hash || '').toLowerCase() === enteredHash;
    if (valid) {
      delete otpStore[uname];
      await storeSet('otpStore', otpStore);
    }
    return res.status(200).json({ success: true, valid });
  }

  // Centralized Access Token & QR Pass Generation (Vercel Authority, not ESP)
  if (action === 'token_issue') {
    const authHdr = req.headers.authorization || '';
    const rawAdminTok = body.adminToken || (authHdr.startsWith('Bearer ') ? authHdr.slice(7) : '');
    const adminClaims = verifyToken(rawAdminTok);
    const issuedBy = String((adminClaims && adminClaims.username) || body.issuedBy || '').trim();
    const isAdminUser = (adminClaims && adminClaims.role === 'admin') || issuedBy.toLowerCase() === 'yash_gajjar';
    if (!isAdminUser) {
      return res.status(403).json({ success: false, message: 'Admin authorization required to issue centralized access tokens' });
    }

    const targetUser = String(body.username || 'Mahi_Gajjar').trim();
    const targetRole = String(body.role || 'guarded_operator').trim();
    const ttlHours = Math.max(1, Math.min(720, Number(body.ttlHours || 24)));
    const now = Date.now();
    const expiresAt = now + ttlHours * 3600 * 1000;
    const tokenId = sha256(`${targetUser}:${now}:${Math.random()}`).slice(0, 12);

    const token = signToken({
      tid: tokenId,
      username: targetUser,
      role: targetRole,
      issuedBy: issuedBy || 'Yash_Gajjar',
      iat: now,
      exp: expiresAt
    });
    const qrToken = `CYBER_VT:${token}`;

    const tokenRegistry = (await storeGet('accessTokens', {})) || {};
    tokenRegistry[tokenId] = {
      id: tokenId,
      username: targetUser,
      role: targetRole,
      issuedBy: issuedBy || 'Yash_Gajjar',
      createdAt: now,
      expiresAt,
      revoked: false
    };
    const backend = await storeSet('accessTokens', tokenRegistry);
    return res.status(200).json({
      success: true,
      tokenId,
      username: targetUser,
      role: targetRole,
      token,
      qrToken,
      expiresAt,
      storageBackend: backend
    });
  }

  if (action === 'token_verify') {
    let rawTok = String(body.token || body.qrToken || '').trim();
    if (rawTok.startsWith('CYBER_VT:')) rawTok = rawTok.slice(9).trim();
    const claims = verifyToken(rawTok);
    if (!claims || !claims.username) {
      return res.status(401).json({ success: false, valid: false, message: 'Invalid or tampered Vercel access token' });
    }
    if (claims.exp && Date.now() > Number(claims.exp)) {
      return res.status(401).json({ success: false, valid: false, expired: true, message: 'Access token expired' });
    }
    const tokenRegistry = (await storeGet('accessTokens', {})) || {};
    if (claims.tid && tokenRegistry[claims.tid] && tokenRegistry[claims.tid].revoked) {
      return res.status(403).json({ success: false, valid: false, revoked: true, message: 'Access token revoked by Admin' });
    }
    return res.status(200).json({
      success: true,
      valid: true,
      tokenId: claims.tid || '',
      username: claims.username,
      role: claims.role || 'guarded_operator',
      issuedBy: claims.issuedBy || 'Yash_Gajjar',
      expiresAt: claims.exp || null,
      token: rawTok
    });
  }

  if (action === 'token_list') {
    const tokenRegistry = (await storeGet('accessTokens', {})) || {};
    const list = Object.values(tokenRegistry).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, 30);
    return res.status(200).json({ success: true, tokens: list });
  }

  if (action === 'token_revoke') {
    const tokenId = String(body.tokenId || '').trim();
    if (!tokenId) return res.status(400).json({ success: false, message: 'Missing tokenId' });
    const tokenRegistry = (await storeGet('accessTokens', {})) || {};
    if (tokenRegistry[tokenId]) {
      tokenRegistry[tokenId].revoked = true;
      await storeSet('accessTokens', tokenRegistry);
    }
    return res.status(200).json({ success: true, revoked: tokenId });
  }

  return res.status(400).json({ success: false, message: 'Unsupported auth action' });
};
