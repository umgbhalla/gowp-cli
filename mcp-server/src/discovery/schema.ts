export interface DiscoveryDocument {
  kind?: "discovery#restDescription";
  name: string;
  version: string;
  title?: string;
  description?: string;
  rootUrl: string;
  servicePath: string;
  baseUrl?: string;
  resources?: Record<string, RestResource>;
  schemas?: Record<string, JsonSchema>;
  parameters?: Record<string, MethodParameter>;
  auth?: AuthDescription;
}

export interface AuthDescription {
  oauth2?: {
    scopes?: Record<string, { description?: string }>;
  };
}

export interface RestResource {
  methods?: Record<string, RestMethod>;
  resources?: Record<string, RestResource>;
}

export interface RestMethod {
  id?: string;
  description?: string;
  httpMethod: string;
  path: string;
  flatPath?: string;
  parameters?: Record<string, MethodParameter>;
  parameterOrder?: string[];
  request?: SchemaRef;
  response?: SchemaRef;
  scopes?: string[];
  supportsMediaDownload?: boolean;
  supportsMediaUpload?: boolean;
  mediaUpload?: MediaUpload;
}

export interface MethodParameter {
  type?: string;
  description?: string;
  location?: "path" | "query" | string;
  required?: boolean;
  format?: string;
  default?: string;
  enum?: string[];
  enumDescriptions?: string[];
  repeated?: boolean;
  minimum?: string;
  maximum?: string;
  deprecated?: boolean;
}

export interface JsonSchema {
  id?: string;
  type?: string;
  description?: string;
  properties?: Record<string, JsonSchema>;
  $ref?: string;
  items?: JsonSchema;
  required?: string[];
  additionalProperties?: JsonSchema;
  readOnly?: boolean;
  format?: string;
  default?: string;
  enum?: string[];
}

export interface SchemaRef {
  $ref?: string;
  parameterName?: string;
}

export interface MediaUpload {
  protocols?: {
    simple?: {
      path: string;
      multipart?: boolean;
    };
  };
  accept?: string[];
}
