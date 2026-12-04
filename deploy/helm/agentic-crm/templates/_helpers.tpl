{{- define "crm.fullname" -}}{{ .Release.Name }}{{- end -}}
{{- define "crm.labels" -}}
app.kubernetes.io/part-of: agentic-crm
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end -}}
{{- define "crm.image" -}}
{{- $img := index .root.Values.image .kind -}}{{ $img.repository }}:{{ $img.tag }}
{{- end -}}
