# Question: default operation identity prefix with path/operation server overrides

This is an observation, not a confirmed product defect. Cases IA-025-server-path and IA-025-server-operation at commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`, Node `v24.19.0`, Windows `10.0.26200.7840`.

With root server `/v1`, path server `/v2` and optionally operation server `/v3`, the normalized server metadata correctly retains the effective path/operation override. The default normalized operation identity and probe URL nevertheless use `/v1/widgets`.

The dedicated OpenAPI matrix promises mapping for root/path/operation servers. The Phase 3 guide describes prefixing identities when declared servers share a base path, but does not clearly specify this rule when server declarations at different scopes have different base paths. The original plan inferred that metadata precedence also dictated identity prefixing; that inference is not an explicit project promise and is therefore not used as a bug oracle.

The corrected checks assert the documented effective-server metadata, bound traffic to the explicit finite local routes, and preserve the actual identity/request paths for discussion. No implementation behavior was used to redefine the supported metadata promise.

Questions: Should identity/probing use each operation's effective server base, the root server base, or an explicit source pathPrefix when bases differ? Should this choice be documented or diagnosed to prevent readers from confusing server metadata with the runtime target selected through apiBaseUrl?
