const jwt = require("jsonwebtoken");
const config = require("../config/env");

function signToken(user) {
  if (!config.jwtSecret) {
    throw new Error("JWT_SECRET is not configured.");
  }
  return jwt.sign(
    { sub: user.id, email: user.email, displayName: user.displayName, role: user.role },
    config.jwtSecret,
    { expiresIn: "12h", issuer: "pulsereel-api" }
  );
}

function parseBearer(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  return header.slice(7).trim();
}

function requireAuth(req, res, next) {
  const token = parseBearer(req);
  if (!token) {
    return res.status(401).json({ error: "Authentication required (missing Bearer token)." });
  }
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { issuer: "pulsereel-api" });
    req.user = {
      id: decoded.sub,
      email: decoded.email,
      displayName: decoded.displayName,
      role: decoded.role
    };
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired token." });
  }
}

function optionalAuth(req, _res, next) {
  const token = parseBearer(req);
  if (token) {
    try {
      const decoded = jwt.verify(token, config.jwtSecret, { issuer: "pulsereel-api" });
      req.user = {
        id: decoded.sub,
        email: decoded.email,
        displayName: decoded.displayName,
        role: decoded.role
      };
    } catch {
      req.user = null;
    }
  }
  next();
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: role '${req.user.role}' cannot access this resource. Required: ${allowedRoles.join(", ")}.`
      });
    }
    return next();
  };
}

module.exports = { signToken, requireAuth, optionalAuth, requireRole };
